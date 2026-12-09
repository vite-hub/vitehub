import { afterEach, describe, expect, it, vi } from "vitest"

import { defineChannel } from "@vite-hub/channels"
import { setChannelRuntimeRegistry } from "@vite-hub/channels/server"
import type { ChannelHandler } from "@vite-hub/channels"

import { discord } from "@vite-hub/channels/adapters"
import { discordGatewayDaemon, discordGatewayIntents, runDiscordGateway } from "../src/server/discord-gateway-daemon.ts"
import { messageCreate, startFakeGateway } from "./fixtures/fake-discord-gateway.ts"

import type { DiscordGatewaySession } from "../src/server/discord-gateway-daemon.ts"
import type { FakeGateway } from "./fixtures/fake-discord-gateway.ts"

let gateway: FakeGateway | undefined

afterEach(async () => {
  setChannelRuntimeRegistry(undefined)
  await gateway?.stop()
  gateway = undefined
})

function memoryState() {
  let value: DiscordGatewaySession | null | undefined
  return {
    get: async () => value,
    set: vi.fn(async (next: DiscordGatewaySession | null) => { value = next }),
    current: () => value,
  }
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe("the Discord Gateway Daemon", () => {
  it("identifies, heartbeats, runs the mention handler once per message, and resumes after a drop", { timeout: 30_000 }, async () => {
    const fake = gateway = await startFakeGateway({ heartbeatInterval: 50 })
    const mention = vi.fn<ChannelHandler>()
    setChannelRuntimeRegistry({ support: async () => defineChannel({ adapter: discord(), on: { mention } }) })
    const state = memoryState()
    const controller = new AbortController()
    const running = discordGatewayDaemon("support", { url: fake.url, token: "fake-token", backoffMs: 10 }).run({ signal: controller.signal, state })

    expect(await fake.next(payload => payload.op === 2)).toEqual({
      op: 2,
      d: { token: "fake-token", intents: discordGatewayIntents, properties: { os: "linux", browser: "vitehub", device: "vitehub" } },
    })
    expect(discordGatewayIntents).toBe(4608)
    await fake.next(payload => payload.op === 1)
    await until(() => state.current()?.sessionId === "session-1", "the session is saved after READY")

    const first = fake.connections[0]!
    first.send(messageCreate(2, { id: "message-1", content: "<@bot-1> hi", mentions: ["bot-1"] }))
    first.send(messageCreate(3, { id: "message-2", content: "not for the bot" }))
    first.send(messageCreate(4, { id: "message-3", content: "the bot's own message", authorId: "bot-1", mentions: ["bot-1"] }))
    await until(() => mention.mock.calls.length === 1, "the mention handler runs")
    expect(mention).toHaveBeenCalledWith({
      name: "mention",
      id: "message-1",
      data: { author: { id: "user-1", isBot: false, name: "Ada" }, direct: false, id: "message-1", text: "<@bot-1> hi", thread: "discord:guild-1:channel-1" },
    }, { channel: "support" })

    first.drop()
    expect(await fake.next(payload => payload.op === 6)).toEqual({ op: 6, d: { token: "fake-token", session_id: "session-1", seq: 4 } })
    expect(fake.connections).toHaveLength(2)
    expect(fake.connections[1]!.received.some(payload => payload.op === 2)).toBe(false)

    const second = fake.connections[1]!
    second.send(messageCreate(6, { id: "message-1", content: "<@bot-1> hi", mentions: ["bot-1"] }))
    second.send(messageCreate(7, { id: "message-4", content: "a direct message", guildId: null }))
    await until(() => mention.mock.calls.length === 2, "the direct message runs the handler")
    expect(mention.mock.calls.map(([event]) => event.id)).toEqual(["message-1", "message-4"])

    controller.abort()
    await running
    await until(() => second.closeCode !== undefined, "the client closes the connection")
    expect(second.closeCode).toBe(4000)
    expect(state.current()).toEqual({ botUserId: "bot-1", resumeUrl: fake.url, seq: 7, sessionId: "session-1" })
  })

  it("replays a failed handoff even if a later dispatch arrives before disconnect", { timeout: 10_000 }, async () => {
    const sockets: TestSocket[] = []
    class TestSocket extends EventTarget {
      readyState = 1
      sent: unknown[] = []
      constructor() {
        super()
        sockets.push(this)
      }

      send(data: string) {
        this.sent.push(JSON.parse(data))
      }

      receive(data: object) {
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }))
      }

      close() {
        this.readyState = 3
        this.dispatchEvent(new CloseEvent("close", { code: 4000 }))
      }
    }
    const handled: string[] = []
    let rejectHandoff = () => {}
    const failed = new Promise<void>((resolve) => { rejectHandoff = resolve })
    const mention = vi.fn<ChannelHandler>(async (event) => {
      if (event.id === "failed" && mention.mock.calls.length === 1) {
        await failed
        return [new Error("Queue is unavailable"), undefined]
      }
      handled.push(event.id)
    })
    setChannelRuntimeRegistry({ support: async () => defineChannel({ adapter: discord(), on: { mention } }) })
    const state = memoryState()
    const controller = new AbortController()
    const running = discordGatewayDaemon("support", { WebSocket: TestSocket as unknown as typeof WebSocket, token: "fake-token", backoffMs: 10 }).run({ signal: controller.signal, state })

    try {
      await until(() => sockets.length === 1, "the first socket opens")
      const first = sockets[0]!
      first.receive({ op: 10, d: { heartbeat_interval: 60_000 } })
      first.receive({ op: 0, t: "READY", s: 1, d: { session_id: "session-1", user: { id: "bot-1" } } })
      await until(() => state.current()?.seq === 1, "READY is saved")
      const earlier = messageCreate(2, { id: "failed", content: "first", guildId: null })
      const later = messageCreate(3, { id: "later", content: "second", guildId: null })
      first.receive(earlier)
      await until(() => mention.mock.calls.length === 1, "the first handoff starts")
      first.receive(later)
      first.receive({ op: 1 })
      expect(first.sent).toContainEqual({ op: 1, d: 3 })
      first.close()
      rejectHandoff()

      await until(() => sockets.length === 2, "the next socket opens")
      const second = sockets[1]!
      second.receive({ op: 10, d: { heartbeat_interval: 60_000 } })
      expect(second.sent).toContainEqual({ op: 6, d: { token: "fake-token", session_id: "session-1", seq: 1 } })
      expect(handled).toEqual([])
      second.receive(earlier)
      second.receive(later)
      await until(() => handled.length === 2, "Discord replays both mentions")
      expect(handled).toEqual(["failed", "later"])
    }
    finally {
      rejectHandoff()
      controller.abort()
      await running
    }
  })

  it("resumes a saved session in a new process", { timeout: 30_000 }, async () => {
    const fake = gateway = await startFakeGateway({ heartbeatInterval: 1_000 })
    const controller = new AbortController()
    const running = runDiscordGateway({
      token: "fake-token",
      signal: controller.signal,
      session: { botUserId: "bot-1", resumeUrl: fake.url, seq: 41, sessionId: "session-1" },
      onSession: () => {},
      onMention: () => {},
    })
    expect(await fake.next(payload => payload.op === 6)).toEqual({ op: 6, d: { token: "fake-token", session_id: "session-1", seq: 41 } })
    controller.abort()
    await running
  })

  it("identifies again after an invalid session that cannot resume", { timeout: 30_000 }, async () => {
    const fake = gateway = await startFakeGateway({ heartbeatInterval: 1_000 })
    const controller = new AbortController()
    const sessions: Array<DiscordGatewaySession | null> = []
    const running = runDiscordGateway({ url: fake.url, token: "fake-token", signal: controller.signal, backoffMs: 10, onSession: (session) => { sessions.push(session) }, onMention: () => {} })
    await fake.next(payload => payload.op === 2)
    await until(() => sessions.length === 1, "READY saves the session")
    fake.connections[0]!.send({ op: 9, d: false })
    await fake.next((payload, connection) => payload.op === 2 && connection === fake.connections[1])
    expect(sessions).toContain(null)
    controller.abort()
    await running
  })

  it("stops with an error when Discord rejects the token", { timeout: 30_000 }, async () => {
    const fake = gateway = await startFakeGateway({ heartbeatInterval: 1_000 })
    const running = runDiscordGateway({ url: fake.url, token: "bad-token", signal: new AbortController().signal, onSession: () => {}, onMention: () => {} })
    await fake.next(payload => payload.op === 2)
    fake.connections[0]!.close(4004)
    await expect(running).rejects.toThrow(/4004/)
  })

  it("is off without DISCORD_BOT_TOKEN and names the variable", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "")
    try {
      expect(await discordGatewayDaemon("support").disabled()).toBe("Set DISCORD_BOT_TOKEN to turn on the Discord Channel \"support\".")
      expect(await discordGatewayDaemon("support", { token: "token" }).disabled()).toBeUndefined()
    }
    finally {
      vi.unstubAllEnvs()
    }
  })
})
