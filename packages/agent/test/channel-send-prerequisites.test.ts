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

const gatewayChannel = `import { discord } from "@vite-hub/agent/channels"
import { defineChannel } from "@vite-hub/channels"
export default defineChannel({ adapter: discord(), on: { mention: () => {} } })
`

afterEach(async () => {
  vi.doUnmock("@chat-adapter/discord")
  vi.doUnmock("@vite-hub/kv")
  vi.resetModules()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

describe("Discord Channel send prerequisites", () => {
  it("requires the bot token and application ID in Server Env but leaves the public key optional", async () => {
    const root = await app({ "server/channels/discord.ts": gatewayChannel })
    const { discord } = discoverAgentChannelEnv({ rootDir: root })
    expect(discord).toMatchObject({
      applicationId: { required: true },
      botToken: { required: true },
      publicKey: { required: false },
    })
  })

  it.each([
    ["true", true, true],
    ["(true)", true, true],
    ["createDiscordAdapter(credentials)", false, false],
    ["customAdapter", false, false],
    ['{ userName: "Bot" }', true, true],
    ['{ applicationId: "app-id" }', false, true],
    ['{ botToken: "bot-token" }', true, false],
    ["{ postMessage: sendMessage }", false, false],
  ])("discovers the Env requirements for adapter: %s", async (adapter, applicationId, botToken) => {
    const root = await app({ "server/channels/discord.ts": gatewayChannel.replace("discord()", `discord({ adapter: ${adapter} })`) })

    expect(discoverAgentChannelEnv({ rootDir: root }).discord).toMatchObject({
      applicationId: { required: applicationId },
      botToken: { required: botToken },
    })
  })

  it("builds the adapter without a public key, and rejects each interaction request", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => ({
      useServerEnv: () => ({ discord: { applicationId: "app-id", botToken: "bot-token" } }),
    }))
    const createDiscordAdapter = vi.fn((_options?: Record<string, unknown>) => ({ name: "discord" }))
    vi.doMock("@chat-adapter/discord", () => ({ createDiscordAdapter }))
    const { discord } = await import("../src/channels.ts")
    const channel = discord({ adapter: true })

    if (typeof channel.adapter !== "function") throw new Error("Expected Discord adapter resolver.")
    await channel.adapter({} as never)
    const options = createDiscordAdapter.mock.calls[0]?.[0]
    expect(options).toMatchObject({ applicationId: "app-id", botToken: "bot-token" })
    expect(options).not.toHaveProperty("publicKey")
    const verifier = options?.webhookVerifier
    if (typeof verifier !== "function") throw new Error("Expected a webhook verifier.")
    expect(await verifier(new Request("https://example.com"), "{}")).toBe(false)
  })

  it("fails a send for a missing package without a retry", async () => {
    vi.resetModules()
    vi.doMock("@chat-adapter/discord", () => { throw new Error("Cannot find package") })
    const { discord } = await import("../src/channels.ts")

    const channel = createChannel("discord", { adapter: discord({ adapter: true }) })
    const [error] = await channel.send("Hello", { recipient: "discord:channel" })
    expect(error).toMatchObject({ code: "CHANNEL_SEND_FAILED", cause: { code: "AGENT_R0365", isRetryable: false } })
    expect(isNonRetryableQueueError(error)).toBe(true)
  })

  it("keeps transient Channel send failures retryable", async () => {
    const { discord } = await import("../src/channels.ts")
    const postMessage = vi.fn(async () => { throw new Error("Temporary provider failure") })
    const channel = createChannel("discord", { adapter: discord({ adapter: { postMessage } as never }) })
    const [error] = await channel.send("Hello", { recipient: "discord:channel" })
    expect(error).toMatchObject({ code: "CHANNEL_SEND_FAILED" })
    expect(isNonRetryableQueueError(error)).toBe(false)
  })

  it("fails a send for a missing KV package without a retry", async () => {
    vi.resetModules()
    vi.doMock("@vite-hub/kv", () => { throw new Error("KV is not configured") })
    const { discord } = await import("../src/channels.ts")
    const postMessage = vi.fn(async () => ({ id: "sent" }))
    const send = discord({ adapter: { postMessage } as never }).send("Hello", { idempotencyKey: "event-1", recipient: "discord:channel" })

    await expect(send).rejects.toMatchObject({ code: "AGENT_R0365", isRetryable: false })
    expect(postMessage).not.toHaveBeenCalled()
  })

  it.each([
    kvErrorDiagnostics.KV_DISABLED(),
    kvErrorDiagnostics.KV_STORE_NOT_FOUND({ store: "default" }),
  ])("fails without retry when KV reads throw $code", async (cause) => {
    vi.doMock("@vite-hub/kv", () => ({ kv: { get: async () => { throw cause } } }))
    const { discord } = await import("../src/channels.ts")
    const postMessage = vi.fn(async () => ({ id: "sent" }))
    const channel = createChannel("discord", { adapter: discord({ adapter: { postMessage } as never }) })
    const [error] = await channel.send("Hello", { idempotencyKey: "event-1", recipient: "discord:channel" })
    expect(error).toMatchObject({ cause: { code: "AGENT_R0365", cause: { code: cause.code } } })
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
