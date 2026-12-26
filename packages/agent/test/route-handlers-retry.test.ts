import { describe, expect, it, vi } from "vitest"

import { createTelegramPollingRouteHandler } from "../src/server/route-handlers.ts"

const chatRoutes = vi.hoisted(() => ({ failures: 1 }))

vi.mock("../src/server/chat-routes.ts", () => {
  if (chatRoutes.failures > 0) {
    chatRoutes.failures--
    throw new Error("transient chat routes import failure")
  }
  return { createTelegramPollingRouteHandler: () => async () => new Response("ok") }
})

describe("Agent route handlers", () => {
  it("loads the chat routes module again on the next request after a failed load", async () => {
    const handler = createTelegramPollingRouteHandler({} as never)
    const request = new Request("https://example.com/telegram")

    await expect(handler(request)).rejects.toThrow()
    await expect((await handler(request)).text()).resolves.toBe("ok")
  })
})
