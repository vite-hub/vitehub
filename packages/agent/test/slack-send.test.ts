import { describe, expect, it, vi } from "vitest"

import type { ChatConnector } from "@vite-hub/channels/adapters"

declare global {
  interface ViteHubChannelDefinitionModules {
    slack: { default: { adapter: ChatConnector } }
  }
}

function createAdapter() {
  let next = 100
  const ts = () => `1700000000.${next++}`
  return {
    decodeThreadId: vi.fn((threadId: string) => {
      const [, channel = "", threadTs = ""] = threadId.split(":")
      return { channel, threadTs }
    }),
    encodeThreadId: vi.fn(({ channel, threadTs }: { channel: string, threadTs: string }) => `slack:${channel}:${threadTs}`),
    openDM: vi.fn(async (userId: string) => `slack:D${userId}:`),
    postChannelMessage: vi.fn(async (channelId: string) => {
      const id = ts()
      return { id, raw: { ts: id }, threadId: `slack:${channelId.split(":")[1]}:${id}` }
    }),
    postMessage: vi.fn(async (threadId: string) => ({ id: ts(), raw: {}, threadId })),
    editMessage: vi.fn(async (threadId: string, messageId: string) => ({ id: messageId, raw: {}, threadId })),
    deleteMessage: vi.fn(async (_threadId: string, _messageId: string) => {}),
  }
}

describe("useChannel() with a Channel that an Agent defines inline", () => {
  it("preserves a custom sender from an inline defineChannel()", async () => {
    const { defineAgent } = await import("../src/index.ts")
    const { loadInlineAgentChannel } = await import("../src/internal/named-channels.ts")
    const { defineChannel } = await import("@vite-hub/channels")
    const { setChannelRuntimeRegistry, useChannel } = await import("@vite-hub/channels/server")
    const send = vi.fn(async (_message: string, _options: unknown) => ({ id: "receipt" }))
    const adapter = { kind: "custom", send }
    const support = defineAgent({ name: "support", channels: { slack: defineChannel({ adapter }) }, driver: { run: () => "unused" }, runtime: false })
    setChannelRuntimeRegistry({}, name => loadInlineAgentChannel({ support: () => support }, name))
    try {
      const options = { recipient: "test" }
      const [error, receipt] = await useChannel("slack").send("Deploy finished.", options)
      expect(error).toBeUndefined()
      expect(receipt).toMatchObject({ id: "receipt" })
      expect(send).toHaveBeenCalledWith("Deploy finished.", options)
      expect(send.mock.contexts).toEqual([adapter])
    }
    finally {
      setChannelRuntimeRegistry(undefined)
    }
  })

  it("sends from server code, such as a Schedule, through the Agent's slack() Channel", async () => {
    const adapter = createAdapter()
    const { defineAgent } = await import("../src/index.ts")
    const { slack } = await import("@vite-hub/channels/adapters")
    const { loadInlineAgentChannel } = await import("../src/internal/named-channels.ts")
    const { setChannelRuntimeRegistry, useChannel } = await import("@vite-hub/channels/server")
    const support = defineAgent({ name: "support", channels: { slack: slack({ adapter: adapter as never }) }, driver: { run: () => "unused" }, runtime: false })
    const agents = { support: async () => ({ default: support }) }
    setChannelRuntimeRegistry({}, name => loadInlineAgentChannel(agents, name))
    try {
      const [dmError] = await useChannel("slack").send("Your report is ready.", { recipient: { user: "U7" } })
      const [threadError] = await useChannel("slack").send("Deploy finished.", { recipient: "slack:C123:1700000000.001" })
      expect([dmError, threadError]).toEqual([undefined, undefined])
      expect(adapter.openDM).toHaveBeenCalledWith("U7")
      expect(adapter.postMessage.mock.calls).toEqual([
        ["slack:DU7:", { markdown: "Your report is ready." }],
        ["slack:C123:1700000000.001", { markdown: "Deploy finished." }],
      ])
      await expect(loadInlineAgentChannel({ ...agents, other: async () => ({ default: support }) }, "slack")).rejects.toThrow('both define the Channel "slack" inline')
    }
    finally {
      setChannelRuntimeRegistry(undefined)
    }
  })
})
