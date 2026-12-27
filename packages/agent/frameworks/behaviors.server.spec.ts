import { afterEach, describe, expect, it, vi } from "vitest"

import { reactServer } from "./react.tsx"
import { svelteServer } from "./svelte-server.ts"
import { vueServer } from "./vue.ts"

import type { UIMessage } from "ai"
import type { ServerFramework } from "./framework.ts"

function message(id: string): UIMessage {
  return { id, parts: [{ text: id, type: "text" }], role: "user" }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe.each<ServerFramework>([vueServer, reactServer, svelteServer])("Agent hooks on the server in $name", (framework) => {
  it("renders a resumable chat without a request, and keeps two requests apart", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal("fetch", fetch)
    const request = vi.fn(async () => ({ invocations: [] }))

    const [first, second] = await Promise.all([
      framework.render({ chat: { id: "chat-1", messages: [message("a")], resume: true }, list: { request } }),
      framework.render({ chat: { id: "chat-1", messages: [message("b"), message("c")], resume: true }, list: { request } }),
    ])

    expect(first).toBe("<p>1 messages, 0 invocations</p>")
    expect(second).toBe("<p>2 messages, 0 invocations</p>")
    expect(fetch).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(framework.name === "vue" ? 2 : 0)
  })
})
