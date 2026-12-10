import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"
import { createChannel } from "@vite-hub/channels"
import { kvErrorDiagnostics } from "../../kv/src/error-diagnostics.ts"
import { isNonRetryableQueueError } from "../../queue/src/internal/delivery-error.ts"

import { discoverAgentChannelEnv } from "../src/channel-env-discovery.ts"
import { warnChatSendPrerequisites } from "../src/vite.ts"

const roots: string[] = []

async function app(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-send-prerequisites-"))
  roots.push(root)
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), source)
  }
  return root
}

const gatewayChannel = `import { discord } from "@vite-hub/channels/adapters"
import { defineChannel } from "@vite-hub/channels"
export default defineChannel({ adapter: discord(), on: { mention: () => {} } })
`

afterEach(async () => {
  vi.doUnmock("@vite-hub/kv")
  vi.resetModules()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

describe("Discord Channel send prerequisites", () => {
  it.each([
    "discord()",
    "discord({ adapter: true })",
    "discord({ adapter: (true) })",
    "discord({ adapter: { userName: \"Bot\" } })",
    "discord({ adapter: { applicationId: \"app-id\" } })",
    "discord({ adapter: createDiscordAdapter(credentials) })",
  ])("keeps the Discord Env optional for %s, so a Channel without a token is off", async (factory) => {
    const root = await app({ "server/channels/discord.ts": gatewayChannel.replace("discord()", factory) })
    expect(discoverAgentChannelEnv({ rootDir: root }).discord).toMatchObject({
      applicationId: { required: false },
      botToken: { required: false },
      publicKey: { required: false },
    })
  })

  it("keeps transient Channel send failures retryable", async () => {
    const { discord } = await import("@vite-hub/channels/adapters")
    const postMessage = vi.fn(async () => { throw new Error("Temporary provider failure") })
    const channel = createChannel("discord", { adapter: discord({ adapter: { postMessage } as never }) })
    const [error] = await channel.send("Hello", { recipient: "discord:channel" })
    expect(error).toMatchObject({ code: "CHANNEL_SEND_FAILED" })
    expect(isNonRetryableQueueError(error)).toBe(false)
  })

  it("fails a send for a missing KV package without a retry", async () => {
    vi.resetModules()
    vi.doMock("@vite-hub/kv", () => { throw new Error("KV is not configured") })
    const { discord } = await import("@vite-hub/channels/adapters")
    const postMessage = vi.fn(async () => ({ id: "sent" }))
    const send = discord({ adapter: { postMessage } as never }).send("Hello", { idempotencyKey: "event-1", recipient: "discord:channel" })

    await expect(send).rejects.toMatchObject({ code: "CHANNEL_CHAT_PACKAGE_MISSING", isRetryable: false })
    expect(postMessage).not.toHaveBeenCalled()
  })

  it.each([
    kvErrorDiagnostics.KV_DISABLED(),
    kvErrorDiagnostics.KV_STORE_NOT_FOUND({ store: "default" }),
  ])("fails without retry when KV reads throw $code", async (cause) => {
    vi.doMock("@vite-hub/kv", () => ({ kv: { get: async () => { throw cause } } }))
    const { discord } = await import("@vite-hub/channels/adapters")
    const postMessage = vi.fn(async () => ({ id: "sent" }))
    const channel = createChannel("discord", { adapter: discord({ adapter: { postMessage } as never }) })
    const [error] = await channel.send("Hello", { idempotencyKey: "event-1", recipient: "discord:channel" })
    expect(error).toMatchObject({ cause: { code: "CHANNEL_CHAT_PACKAGE_MISSING", cause: { code: cause.code } } })
    expect(isNonRetryableQueueError(error)).toBe(true)
    expect(postMessage).not.toHaveBeenCalled()
  })

  it("warns once at build with every missing package and store", async () => {
    const root = await app({ "package.json": "{}", "server/channels/discord.ts": gatewayChannel })
    const warn = vi.fn()

    warnChatSendPrerequisites({ command: "build", logger: { warn }, root }, undefined, false)

    expect(warn).toHaveBeenCalledOnce()
    const message = String(warn.mock.calls[0]?.[0])
    expect(message).toContain("AGENT_CHANNEL_SEND_PREREQUISITES_MISSING")
    expect(message).toContain("@chat-adapter/discord is installed")
    expect(message).toContain("@vite-hub/kv is installed")
  })

  it("does not warn when the app has no Discord Channel", async () => {
    const root = await app({ "package.json": "{}" })
    const warn = vi.fn()

    warnChatSendPrerequisites({ command: "build", logger: { warn }, root }, undefined, false)

    expect(warn).not.toHaveBeenCalled()
  })

  it("does not warn about the default adapter package for a custom adapter", async () => {
    const root = await app({ "package.json": "{}", "server/channels/discord.ts": gatewayChannel.replace("discord()", "discord({ adapter: customAdapter })") })
    const warn = vi.fn()

    warnChatSendPrerequisites({ command: "build", logger: { warn }, root }, undefined, false)

    expect(warn).toHaveBeenCalledOnce()
    const message = String(warn.mock.calls[0]?.[0])
    expect(message).not.toContain("@chat-adapter/discord")
    expect(message).toContain("threaded or idempotent sends")
  })
})
