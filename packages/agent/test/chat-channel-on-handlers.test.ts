import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest"

import { defineChannel } from "@vite-hub/channels"
import type { ChannelEventJob, ChannelHandler } from "@vite-hub/channels"
import { runChannelEvent, setChannelRuntimeRegistry } from "@vite-hub/channels/server"

import { discord, type ChatMention } from "../src/channels.ts"
import { defineAgent } from "../src/index.ts"
import { channelSimulationEnv } from "../src/internal/channel-simulation.ts"
import { createChannelWebhookRouteHandler } from "../src/server/internal.ts"
import { createLibsqlAgentState } from "../src/state/sqlite.ts"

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
