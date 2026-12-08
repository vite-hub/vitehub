import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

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
  it("requires the bot token and application ID in Server Env, and the public key only when the app uses interactions", async () => {
    const root = await app({ "server/channels/discord.ts": gatewayChannel })
    const { discord } = discoverAgentChannelEnv({ rootDir: root })
    expect(discord).toMatchObject({
      applicationId: { required: true },
      botToken: { required: true },
      publicKey: { required: false },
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

    await expect(discord({ adapter: true }).send("Hello", { recipient: "discord:channel" })).rejects.toMatchObject({
      code: "AGENT_R0365",
      isRetryable: false,
    })
  })

  it("fails a send for a missing KV store without a retry", async () => {
    vi.resetModules()
    vi.doMock("@vite-hub/kv", () => { throw new Error("KV is not configured") })
    const { discord } = await import("../src/channels.ts")
    const postMessage = vi.fn(async () => ({ id: "sent" }))
    const send = discord({ adapter: { postMessage } as never }).send("Hello", { idempotencyKey: "event-1", recipient: "discord:channel" })

    await expect(send).rejects.toMatchObject({ code: "AGENT_R0365", isRetryable: false })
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
})
