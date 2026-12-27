import { describe, expect, it, vi } from "vitest"

const loaded = vi.hoisted(() => new Set<string>())

vi.mock("chat", async (importOriginal) => {
  loaded.add("chat")
  return await importOriginal()
})

const { defineAgent } = await import("../src/index.ts")
const { webChat } = await import("../src/channels.ts")
const handlers = await import("../src/server/internal.ts")

describe("Agent route handlers", () => {
  it("keeps routes and Chat SDK unloaded until their specific handlers run", async () => {
    const agent = defineAgent({ channels: { web: webChat() }, driver: { run: () => "ok" } })
    const routeLoads = vi.fn()
    handlers.onAgentRoutesLoad(routeLoads)

    const chat = handlers.createChannelChatRouteHandler(agent as never)
    const webhook = handlers.createChannelWebhookRouteHandler(agent as never)
    const discord = handlers.createDiscordGatewayRouteHandler(agent as never)
    const matches = await webhook.declaredPathMatcher(new Request("https://app.example/hello"), { agentName: "support" })

    expect(matches("/hello")).toBe(false)
    await expect(handlers.drainInlineChatInvocations()).resolves.toEqual({ active: 0, interrupted: 0, unsettled: 0 })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(routeLoads).not.toHaveBeenCalled()
    expect([...loaded]).toEqual([])

    const chatResponse = await chat(new Request("https://app.example/_vitehub/agents/support/chat", { method: "GET" }), { agentName: "support" })
    expect(chatResponse.status).toBe(405)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(routeLoads).not.toHaveBeenCalled()
    expect([...loaded]).toEqual([])

    await webhook.channels(new Request("https://app.example/_vitehub/channels"), { agentName: "support" })
    expect(routeLoads).toHaveBeenCalledOnce()
    expect([...loaded]).toEqual([])

    const discordResponse = await discord(new Request("https://app.example/_vitehub/discord", { method: "POST" }), { agentName: "support" })
    expect(discordResponse.status).toBe(405)
    expect(loaded.has("chat")).toBe(false)

    const chatAgent = defineAgent({
      channels: {
        slack: {
          adapter: () => ({
            initialize: () => {},
            name: "slack",
            handleWebhook: async () => new Response("ok", { status: 200 }),
          }) as never,
          kind: "chat",
          webhooks: [{ id: "slack", path: "/webhooks/slack", provider: "slack", secret: false }],
        },
      },
      driver: { run: () => "ok" },
    })
    const chatWebhook = handlers.createChannelWebhookRouteHandler(chatAgent as never)
    const response = await chatWebhook(new Request("https://app.example/webhooks/slack", { method: "POST" }), "slack", { agentName: "support" })
    expect(response.status).toBe(200)
    expect(loaded.has("chat")).toBe(true)
  })
})
