import { afterEach, describe, expect, it, vi } from "vitest"

import { ViteHubError } from "@vite-hub/runtime"

import type { BuiltInEnvContext } from "../src/env/server-env.ts"

interface ChatFactoryFields {
  adapter?: (context: BuiltInEnvContext) => Promise<unknown>
  webhooks?: false | unknown[] | { secret?: (context: BuiltInEnvContext) => unknown, secretHeader?: string }
}

function chatFields(channel: object): ChatFactoryFields {
  return channel
}

describe("chat adapter factories at runtime", { timeout: 30_000 }, () => {
  afterEach(() => {
    vi.doUnmock("#vitehub/env/server")
    vi.doUnmock("@chat-adapter/telegram")
    vi.doUnmock("../src/adapters/chat.ts")
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it("reads Telegram values from Server Env before host names", async () => {
    vi.resetModules()
    const { getActiveCloudflareEnv } = await import("@vite-hub/internal/runtime/cloudflare-env")
    const bindings: unknown[] = []
    const useServerEnv = vi.fn(() => {
      bindings.push(getActiveCloudflareEnv())
      return { telegram: { botToken: { unseal: () => "server-token" }, webhookSecret: "server-secret" } }
    })
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv }))
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram" }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    const { telegram } = await import("../src/adapters.ts")
    const channel = telegram()
    const context = { cloudflare: { env: { TELEGRAM_BOT_TOKEN: "host-token" } } } as never

    const { adapter } = chatFields(channel)

    if (typeof adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    await expect(adapter(context)).resolves.toEqual({ name: "telegram" })
    expect(createTelegramAdapter).toHaveBeenCalledWith({ botToken: "server-token", secretToken: "server-secret" })
    expect(useServerEnv).toHaveBeenCalledWith()
    expect(bindings.length).toBeGreaterThan(0)
    for (const env of bindings) expect(env).toEqual({ TELEGRAM_BOT_TOKEN: "host-token" })
  })

  it("loads Server Env again on the next read after a failed load", async () => {
    vi.resetModules()
    let failures = 1
    vi.doMock("#vitehub/env/server", () => {
      if (failures > 0) {
        failures--
        throw new Error("transient Server Env import failure")
      }
      return { useServerEnv: () => ({ telegram: { botToken: "server-token" } }) }
    })
    const { channelEnvValue: readChannelEnv } = await import("../src/server.ts")

    await expect(readChannelEnv("telegram", "botToken", {})).rejects.toThrow("error when mocking a module")
    await expect(readChannelEnv("telegram", "botToken", {})).resolves.toBe("server-token")
  })

  it("keeps explicit Telegram options ahead of Server Env", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv: () => ({ telegram: { botToken: "server-token" } }) }))
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram" }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    const { telegram } = await import("../src/adapters.ts")
    const channel = telegram({ botToken: "option-token", webhookSecret: false })

    const { adapter } = chatFields(channel)

    if (typeof adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    await adapter({} as never)
    expect(createTelegramAdapter).toHaveBeenCalledWith({ allowUnverifiedWebhooks: true, botToken: "option-token" })
  })

  it("reads host names only for fields that Server Env does not declare", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv: () => ({ telegram: { webhookSecret: undefined } }) }))
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram" }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    const { telegram } = await import("../src/adapters.ts")
    const channel = telegram()

    const { adapter } = chatFields(channel)

    if (typeof adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    await adapter({ cloudflare: { env: { TELEGRAM_BOT_TOKEN: "host-token", TELEGRAM_WEBHOOK_SECRET_TOKEN: "stale-secret" } } } as never)
    expect(createTelegramAdapter).toHaveBeenCalledWith({ botToken: "host-token" })
  })

  it("keeps Server Env module load errors visible", async () => {
    vi.resetModules()
    vi.doMock("#vitehub/env/server", () => { throw new Error("provider module failed") })
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter: vi.fn() }))
    const { telegram } = await import("../src/adapters.ts")
    const channel = telegram()

    const { adapter } = chatFields(channel)

    if (typeof adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    await expect(adapter({ cloudflare: { env: { TELEGRAM_BOT_TOKEN: "host-token" } } } as never)).rejects.toThrow()
  })

  it("keeps Server Env resolution errors visible", async () => {
    vi.resetModules()
    const missing = new ViteHubError("ENV_REQUIRED_MISSING", "[vitehub] Required Env value is missing.")
    vi.doMock("#vitehub/env/server", () => ({ useServerEnv: () => { throw missing } }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter: vi.fn() }))
    const { telegram } = await import("../src/adapters.ts")
    const channel = telegram()

    const { adapter } = chatFields(channel)

    if (typeof adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    await expect(adapter({ cloudflare: { env: { TELEGRAM_BOT_TOKEN: "host-token" } } } as never)).rejects.toBe(missing)
  })

  it("loads provider-backed Channel Env asynchronously", async () => {
    vi.resetModules()
    const group = Object.defineProperty({}, "botToken", {
      enumerable: true,
      get: () => { throw new ViteHubError("ENV_ASYNC_REQUIRED", "[vitehub] Server Env requires asynchronous loading.") },
    })
    const loadServerEnv = vi.fn(async () => ({ telegram: { botToken: "provider-token" } }))
    vi.doMock("#vitehub/env/server", () => ({ loadServerEnv, useServerEnv: () => ({ telegram: group }) }))
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram" }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    const { telegram } = await import("../src/adapters.ts")
    const channel = telegram({ webhookSecret: false })

    const { adapter } = chatFields(channel)

    if (typeof adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
    await adapter({} as never)
    expect(createTelegramAdapter).toHaveBeenCalledWith({ allowUnverifiedWebhooks: true, botToken: "provider-token" })
    expect(loadServerEnv).toHaveBeenCalledOnce()
  })

  it("passes discord() adapter options and the context to the Channels builder", async () => {
    vi.resetModules()
    const createDiscordAdapterFromEnv = vi.fn(async () => ({ name: "discord" }))
    vi.doMock("../src/adapters/chat.ts", async importOriginal => ({ ...await importOriginal<typeof import("../src/adapters/chat.ts")>(), createDiscordAdapterFromEnv }))
    const { discord } = await import("../src/adapters.ts")
    const options = { applicationId: "app-id", publicKey: "public-key" }
    const context = { cloudflare: { env: {} } }
    const channel = discord({ adapter: options })

    const { adapter } = chatFields(channel)

    if (typeof adapter !== "function") throw new Error("Expected Discord adapter resolver.")
    await expect(adapter(context as never)).resolves.toEqual({ name: "discord" })
    expect(createDiscordAdapterFromEnv).toHaveBeenCalledWith(options, context)
  })

  it("resolves a runtime Teams appId before building the adapter", async () => {
    vi.resetModules()
    const createTeamsAdapterFromEnv = vi.fn(async () => ({ name: "teams" }))
    vi.doMock("../src/adapters/chat.ts", async importOriginal => ({ ...await importOriginal<typeof import("../src/adapters/chat.ts")>(), createTeamsAdapterFromEnv }))
    const { teams } = await import("../src/adapters.ts")
    const channel = teams({ adapter: { appId: () => "resolved-app-id" } })

    const { adapter } = chatFields(channel)

    if (typeof adapter !== "function") throw new Error("Expected Teams adapter resolver.")
    await expect(adapter({} as never)).resolves.toMatchObject({ name: "teams" })
    expect(createTeamsAdapterFromEnv).toHaveBeenCalledWith({ appId: "resolved-app-id" }, {})
  })
  it("creates Telegram adapters and webhook verification from Telegram options", async () => {
    vi.resetModules()
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram" }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    try {
      const { telegram } = await import("../src/adapters.ts")
      const channel = telegram({
        allowedUserIds: async () => ["123"],
        botToken: () => ({ unseal: () => "bot-token" }),
        mode: "webhook",
        userName: "support",
        webhookSecret: () => ({ unseal: () => "webhook-secret" }),
      })

      const { adapter } = chatFields(channel)

      if (typeof adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
      await expect(adapter({} as never)).resolves.toEqual({ name: "telegram" })
      expect(createTelegramAdapter).toHaveBeenCalledWith({
        allowedUserIds: ["123"],
        botToken: "bot-token",
        mode: "webhook",
        secretToken: "webhook-secret",
        userName: "support",
      })

      const webhooks = chatFields(channel).webhooks
      if (!webhooks || typeof webhooks !== "object" || Array.isArray(webhooks)) {
        throw new Error("Expected Telegram webhook registration.")
      }
      expect(webhooks.secretHeader).toBe("x-telegram-bot-api-secret-token")
      if (typeof webhooks.secret !== "function") throw new Error("Expected webhook secret resolver.")
      await expect(Promise.resolve(webhooks.secret({} as never))).resolves.toBe("webhook-secret")
    }
    finally {
      vi.doUnmock("@chat-adapter/telegram")
      vi.resetModules()
    }
  })

  it("uses standard Telegram environment bindings when options are omitted", async () => {
    vi.resetModules()
    const createTelegramAdapter = vi.fn(() => ({ name: "telegram" }))
    vi.doMock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
    try {
      const { telegram } = await import("../src/adapters.ts")
      const channel = telegram()
      const context = {
        cloudflare: {
          env: {
            TELEGRAM_BOT_TOKEN: "bot-token",
            TELEGRAM_WEBHOOK_SECRET_TOKEN: "webhook-secret",
          },
        },
      } as never

      const { adapter } = chatFields(channel)

      if (typeof adapter !== "function") throw new Error("Expected Telegram adapter resolver.")
      await expect(adapter(context)).resolves.toEqual({ name: "telegram" })
      expect(createTelegramAdapter).toHaveBeenCalledWith({
        botToken: "bot-token",
        secretToken: "webhook-secret",
      })

      const webhooks = chatFields(channel).webhooks
      if (!webhooks || typeof webhooks !== "object" || Array.isArray(webhooks)) {
        throw new Error("Expected Telegram webhook registration.")
      }
      if (typeof webhooks.secret !== "function") throw new Error("Expected webhook secret resolver.")
      vi.stubGlobal("process", undefined)
      await expect(Promise.resolve(webhooks.secret(context))).resolves.toBe("webhook-secret")
      await expect(Promise.resolve(webhooks.secret({ cloudflare: { env: {} } } as never))).resolves.toBeUndefined()
    }
    finally {
      vi.unstubAllGlobals()
      vi.doUnmock("@chat-adapter/telegram")
      vi.resetModules()
    }
  })

  it("keeps a Teams adapter factory as given", async () => {
    const { teams } = await import("../src/adapters.ts")
    const factory = () => ({ name: "teams" }) as never
    expect(chatFields(teams({ adapter: factory })).adapter).toBe(factory)
  })

  it("uses polling Telegram channels without a webhook route", async () => {
    const { telegram } = await import("../src/adapters.ts")
    expect(chatFields(telegram({ mode: "polling" })).webhooks).toBe(false)
  })

  it("rejects ambiguous Telegram webhook configuration", async () => {
    const { telegram } = await import("../src/adapters.ts")
    const options = { webhookSecret: "provider-secret", webhooks: { secret: () => "route-secret" } }
    expect(() => telegram(options)).toThrow("`telegram()` takes `webhookSecret` or `webhooks`, not both.")
  })
})
