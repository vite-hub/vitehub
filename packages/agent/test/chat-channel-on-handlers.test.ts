import { createHmac } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest"

import { createSlackAdapter } from "@chat-adapter/slack"
import { defineChannel } from "@vite-hub/channels"
import { runChannelEvent, setChannelRuntimeRegistry } from "@vite-hub/channels/server"

import type { ChatMention } from "@vite-hub/channels/adapters"
import { discord, slack } from "@vite-hub/channels/adapters"
import { defineAgent } from "../src/index.ts"
import { readAgentChannelDeliveries } from "../src/internal/channel-delivery.ts"
import { channelSimulationEnv } from "../src/internal/channel-simulation.ts"
import { createChannelWebhookRouteHandler } from "../src/server/internal.ts"
import { createLibsqlAgentState } from "../src/state/sqlite.ts"

import type { ChannelEventJob, ChannelHandler } from "@vite-hub/channels"

function mentionRequest(text: string, id = "message-1"): Request {
  return new Request("https://example.com/_vitehub/channels/discord", {
    body: JSON.stringify({ id: "conversation-1", messages: [{ id, role: "user", parts: [{ type: "text", text }] }] }),
    headers: { "content-type": "application/json" },
    method: "POST",
  })
}

describe("on handlers of a chat Channel", () => {
  const previous = { simulate: process.env[channelSimulationEnv], nodeEnv: process.env.NODE_ENV }

  beforeEach(() => {
    process.env[channelSimulationEnv] = "simulate"
    process.env.NODE_ENV = "development"
  })

  afterEach(() => {
    setChannelRuntimeRegistry(undefined)
    for (const [key, value] of [[channelSimulationEnv, previous.simulate], ["NODE_ENV", previous.nodeEnv]] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  it("runs the mention handler once for a Discord mention, with no Agent Definition", { timeout: 20_000 }, async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "vitehub-chat-on-handlers-"))
    const state = createLibsqlAgentState({ url: `file:${join(stateDir, "state.sqlite")}` })
    const mention = vi.fn<ChannelHandler>()
    const run = vi.fn(() => "unexpected reply")
    const channel = defineChannel({ adapter: discord(), on: { mention } })
    setChannelRuntimeRegistry({ discord: async () => channel })
    const host = defineAgent({
      name: "channel-discord",
      runtime: false,
      channels: { discord: channel },
      driver: { run },
    })
    const handler = createChannelWebhookRouteHandler(host)
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await handler(mentionRequest("check https://example.com"), "discord", { agentName: "channel-discord", state })
        expect(response.status).toBe(200)
        await response.text()
      }
      expect(run).not.toHaveBeenCalled()
      expect(mention).toHaveBeenCalledOnce()
      expect(mention).toHaveBeenCalledWith({
        name: "mention",
        id: "message-1",
        data: {
          author: { id: "learner", isBot: false, name: expect.any(String) },
          direct: true,
          id: "message-1",
          text: "check https://example.com",
          thread: expect.stringMatching(/^discord:learner:/),
        },
      }, { channel: "discord" })
    }
    finally {
      await state.disconnect()
      await rm(stateDir, { force: true, recursive: true })
    }
  })

  it("types the mention event from the chat adapter", () => {
    defineChannel({ adapter: discord(), on: { mention: (event) => { expectTypeOf(event.data).toEqualTypeOf<ChatMention>() } } })
  })

  it("runs the mention handler again when the platform sends the message again after a throw", { timeout: 20_000 }, async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "vitehub-chat-on-handlers-"))
    const state = createLibsqlAgentState({ url: `file:${join(stateDir, "state.sqlite")}` })
    const mention = vi.fn<ChannelHandler>().mockRejectedValueOnce(new Error("Discord is down"))
    const channel = defineChannel({ adapter: discord(), on: { mention } })
    setChannelRuntimeRegistry({ discord: async () => channel })
    const host = defineAgent({
      name: "channel-discord",
      runtime: false,
      channels: { discord: channel },
      driver: { run: () => "unexpected reply" },
    })
    const handler = createChannelWebhookRouteHandler(host)
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        await (await handler(mentionRequest("hi", "message-2"), "discord", { agentName: "channel-discord", state })).text()
      }
      expect(mention).toHaveBeenCalledTimes(2)
    }
    finally {
      await state.disconnect()
      await rm(stateDir, { force: true, recursive: true })
    }
  })

  it("retries a throwing mention handler through the Queue", { timeout: 20_000 }, async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "vitehub-chat-on-handlers-"))
    const state = createLibsqlAgentState({ url: `file:${join(stateDir, "state.sqlite")}` })
    const mention = vi.fn<ChannelHandler>().mockRejectedValueOnce(new Error("Discord is down"))
    const channel = defineChannel({ adapter: discord(), on: { mention } })
    const jobs: ChannelEventJob[] = []
    setChannelRuntimeRegistry({ discord: async () => channel }, undefined, { enqueue: async (job) => { jobs.push(job) } })
    const host = defineAgent({
      name: "channel-discord",
      runtime: false,
      channels: { discord: channel },
      driver: { run: () => "unexpected reply" },
    })
    const handler = createChannelWebhookRouteHandler(host)
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await handler(mentionRequest("hi", "message-3"), "discord", { agentName: "channel-discord", state })
        expect(response.status).toBe(200)
        await response.text()
      }
      expect(jobs).toHaveLength(1)
      expect(mention).not.toHaveBeenCalled()
      await expect(runChannelEvent(jobs[0]!)).rejects.toThrow("Discord is down")
      await runChannelEvent(jobs[0]!)
      expect(mention).toHaveBeenCalledTimes(2)
    }
    finally {
      await state.disconnect()
      await rm(stateDir, { force: true, recursive: true })
    }
  })
})

const signingSecret = "test-secret"
const slackThread = "slack:C1:1700000000.000001"

function slackRequest(id: number, addressed: boolean, retry = false, eventId = `Ev${id}`): Request {
  const ts = `1700000000.${String(id).padStart(6, "0")}`
  const body = JSON.stringify({
    type: "event_callback", event_id: eventId, team_id: "T1",
    event: {
      type: addressed ? "app_mention" : "message", user: "U1", channel: "C1", ts,
      thread_ts: "1700000000.000001", text: addressed ? `<@UBOT> mention ${id}` : `reply ${id}`,
    },
  })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}`
  const headers = new Headers({ "content-type": "application/json", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature })
  if (retry) headers.set("x-slack-retry-num", "1")
  return new Request("https://example.com/_vitehub/channels/slack", { body, headers, method: "POST" })
}

async function slackFixture(mention: ChannelHandler<ChatMention>) {
  const state = createLibsqlAgentState({ url: "file::memory:" })
  await state.connect()
  const adapter = createSlackAdapter({ botToken: "xoxb-test", signingSecret })
  Reflect.set(adapter, "_client", {
    auth: { test: async () => ({ ok: true, user_id: "UBOT" }) },
    conversations: { replies: async () => ({ ok: true, messages: [] }) },
    users: { info: async () => ({ ok: true, user: { id: "U1", name: "ada" } }) },
    chat: { postMessage: async () => ({ ok: true, ts: "1700000000.01" }) },
  })
  const run = vi.fn(() => "agent reply")
  const host = defineAgent({
    name: "channel-slack",
    runtime: false,
    channels: { slack: defineChannel({ adapter: slack({ adapter, messages: {
      concurrency: "queue", lockScope: "thread", replyToSubscribedThreads: true, state, stream: false, triggerHistory: "none",
    } }), on: { mention } }) },
    driver: { run },
  })
  const handler = createChannelWebhookRouteHandler(host)
  const send = async (request: Request) => {
    const pending: Promise<unknown>[] = []
    const response = await handler(request, "slack", { agentName: "channel-slack", waitUntil: task => { pending.push(task) } })
    expect(response.status).toBe(200)
    while (pending.length) await Promise.all(pending.splice(0))
  }
  return { run, send, state }
}

describe("Slack chat Channel webhooks", () => {
  it.each([false, true])("runs only the addressed messages in a batch (subscribed: %s)", async (subscribed) => {
    const mention = vi.fn<ChannelHandler<ChatMention>>()
    const { run, send, state } = await slackFixture(mention)
    try {
      if (subscribed) await state.subscribe(slackThread)
      const lock = await state.acquireLock(slackThread, 60_000)
      if (!lock) throw new Error("Could not acquire the test lock")
      await send(slackRequest(2, true))
      await send(slackRequest(3, false))
      await state.releaseLock(lock)
      await send(slackRequest(4, false))
      expect(mention.mock.calls.map(([event]) => event.id)).toEqual(["1700000000.000002"])
      expect(run).toHaveBeenCalledTimes(subscribed ? 2 : 0)
    }
    finally {
      await state.disconnect()
    }
  })

  it("records a failed Result without promising a retry through Slack or the Chat SDK", async () => {
    const mention = vi.fn<ChannelHandler<ChatMention>>().mockReturnValueOnce([new Error("Queue is down"), undefined])
    const { run, send, state } = await slackFixture(mention)
    try {
      await send(slackRequest(2, true))
      expect(await readAgentChannelDeliveries(state)).toContainEqual(expect.objectContaining({ status: "failed" }))
      await send(slackRequest(2, true, true))
      await send(slackRequest(2, true, false, "EvRepeat"))
      expect(mention).toHaveBeenCalledOnce()
      expect(run).not.toHaveBeenCalled()
    }
    finally {
      await state.disconnect()
    }
  })
})
