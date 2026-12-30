import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from "vitest"

const { createDiscordAdapter, createTeamsAdapter, createTelegramAdapter } = vi.hoisted(() => ({
  createDiscordAdapter: vi.fn(),
  createTeamsAdapter: vi.fn(),
  createTelegramAdapter: vi.fn(),
}))

vi.mock("@chat-adapter/discord", () => ({ createDiscordAdapter }))
vi.mock("@chat-adapter/teams", () => ({ createTeamsAdapter }))
vi.mock("@chat-adapter/telegram", () => ({ createTelegramAdapter }))
vi.mock("@vite-hub/kv", () => { throw new Error("KV is not configured") })

import { createDiscordAdapterFromEnv, createTeamsAdapterFromEnv, createTelegramAdapterFromEnv, discordConnector, installChannelKV, installChannelServerEnv, slackConnector, teamsConnector, telegramConnector } from "../src/server/internal.ts"
import { createChannel } from "../src/index.ts"
import { discord } from "../src/adapters.ts"

function failingServerEnv() {
  return { useServerEnv: () => { throw new Error("unused provider module failed") } }
}

function postingAdapter(name: string) {
  return { name, postMessage: async () => ({ id: "sent" }) }
}

beforeEach(() => {
  vi.clearAllMocks()
  createDiscordAdapter.mockImplementation(() => postingAdapter("discord"))
  createTeamsAdapter.mockImplementation(() => postingAdapter("teams"))
  createTelegramAdapter.mockImplementation(() => postingAdapter("telegram"))
})

afterEach(() => {
  installChannelServerEnv(undefined)
  installChannelKV(undefined)
  vi.unstubAllGlobals()
})

describe("Discord adapter from Server Env", () => {
  it.each(["channel", "send"])("skips unavailable Server Env for explicit Discord %s credentials", async (mode) => {
    installChannelServerEnv(failingServerEnv())
    const adapter = { applicationId: "app-id", botToken: "bot-token", publicKey: "public-key" }
    if (mode === "send") await expect(discordConnector({ adapter }).send("Hello", { recipient: "discord:channel" })).resolves.toMatchObject({ id: "sent" })
    else await createDiscordAdapterFromEnv(adapter, {})
    expect(createDiscordAdapter).toHaveBeenCalledWith(adapter)
  })

  it.each(["channel", "send"])("reads only omitted Discord %s credentials", async (mode) => {
    const group = {
      get applicationId() { throw new Error("unused application ID provider failed") },
      botToken: "env-token",
      get publicKey() { throw new Error("unused public key provider failed") },
    }
    installChannelServerEnv({ useServerEnv: () => ({ discord: group }) })
    const adapter = { applicationId: "app-id", publicKey: "public-key" }
    if (mode === "send") await expect(discordConnector({ adapter }).send("Hello", { recipient: "discord:channel" })).resolves.toMatchObject({ id: "sent" })
    else await createDiscordAdapterFromEnv(adapter, {})
    expect(createDiscordAdapter).toHaveBeenCalledWith({ ...adapter, botToken: "env-token" })
  })

  it("fills Discord adapter credentials from Server Env", async () => {
    installChannelServerEnv({ useServerEnv: () => ({ discord: { applicationId: "app-id", botToken: { unseal: () => "bot-token" }, publicKey: "public-key" } }) })
    await expect(createDiscordAdapterFromEnv({}, {})).resolves.toMatchObject({ name: "discord" })
    expect(createDiscordAdapter).toHaveBeenCalledWith({ applicationId: "app-id", botToken: "bot-token", publicKey: "public-key" })
  })

  it("unseals sealed Discord options", async () => {
    const adapter = { name: "discord" }
    createDiscordAdapter.mockImplementation(() => adapter)
    await expect(createDiscordAdapterFromEnv({
      applicationId: "app-id",
      botToken: { unseal: () => "bot-token" },
      mentionRoleIds: ["role-1"],
      publicKey: { unseal: () => "public-key" },
      userName: "support",
    }, {})).resolves.toEqual({ name: "discord" })
    expect(createDiscordAdapter).toHaveBeenCalledWith({
      applicationId: "app-id",
      botToken: "bot-token",
      mentionRoleIds: ["role-1"],
      publicKey: "public-key",
      userName: "support",
    })
  })

  it("marks Discord adapters for long-content splitting without passing ViteHub options through", async () => {
    installChannelServerEnv({ useServerEnv: () => ({ discord: { applicationId: "app-id" } }) })
    const adapter = { name: "discord" }
    createDiscordAdapter.mockImplementation(() => adapter)
    const resolved = await createDiscordAdapterFromEnv({ botToken: "bot-token", longContent: { mode: "split" } }, {})
    expect(resolved).toBe(adapter)
    expect(createDiscordAdapter).toHaveBeenCalledWith({ applicationId: "app-id", botToken: "bot-token", webhookVerifier: expect.any(Function) })
    const verifier: unknown = createDiscordAdapter.mock.calls[0]?.[0]?.webhookVerifier
    if (typeof verifier !== "function") throw new Error("Expected a webhook verifier.")
    expect(await verifier(new Request("https://example.com"), "{}")).toBe(false)
    expect(Reflect.get(resolved, Symbol.for("vitehub.discord.longContent.mode"))).toBe("split")
  })

  it("adds Discord thread title support when a bot token is available", async () => {
    const adapter = { name: "discord" }
    createDiscordAdapter.mockImplementation(() => adapter)
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetch)
    const resolved = await createDiscordAdapterFromEnv({
      apiUrl: "https://discord.test/api",
      applicationId: "app-id",
      botToken: { unseal: () => "bot-token" },
      publicKey: "public-key",
    }, {}) as { setThreadTitle?: (threadId: string, title: string) => Promise<void> }
    expect(resolved).toBe(adapter)
    expect(typeof resolved.setThreadTitle === "function").toBe(true)

    await resolved.setThreadTitle?.("discord:guild:channel:thread-1", "  New   Thread   Title  ")
    const longTitle = `ERROR: ${"x".repeat(120)}`
    await resolved.setThreadTitle?.("discord:guild:channel:thread-1", longTitle)

    const request = (name: string) => ({
      body: JSON.stringify({ name }),
      headers: { Authorization: "Bot bot-token", "Content-Type": "application/json" },
      method: "PATCH",
    })
    expect(fetch).toHaveBeenNthCalledWith(1, "https://discord.test/api/channels/thread-1", request("New Thread Title"))
    expect(fetch).toHaveBeenNthCalledWith(2, "https://discord.test/api/channels/thread-1", request(longTitle.slice(0, 100)))
  })
})

it("marks a send with the Discord adapter package missing as non-retryable", async () => {
  vi.doMock("@chat-adapter/discord", () => { throw new Error("Cannot find package") })
  onTestFinished(() => { vi.doMock("@chat-adapter/discord", () => ({ createDiscordAdapter })) })
  const channel = createChannel("discord", { adapter: discord({ adapter: true }) })
  const [error] = await channel.send("Hello", { recipient: "discord:channel" })
  expect(error).toMatchObject({ code: "CHANNEL_SEND_FAILED", cause: { code: "CHANNEL_CHAT_PACKAGE_MISSING", isRetryable: false } })
})

describe("Teams adapter from Server Env", () => {
  it("builds the Teams adapter from Server Env", async () => {
    installChannelServerEnv({ useServerEnv: () => ({ teams: { appId: "app-id", appPassword: { unseal: () => "app-password" }, appTenantId: "tenant-id" } }) })
    await expect(createTeamsAdapterFromEnv({ userName: "support" }, {})).resolves.toMatchObject({ name: "teams" })
    expect(createTeamsAdapter).toHaveBeenCalledWith({ appId: "app-id", appPassword: "app-password", appTenantId: "tenant-id", userName: "support" })
  })

  it("passes a resolved appId through", async () => {
    installChannelServerEnv({ useServerEnv: () => ({ teams: {} }) })
    await createTeamsAdapterFromEnv({ appId: "resolved-app-id" }, {})
    expect(createTeamsAdapter).toHaveBeenCalledWith({ appId: "resolved-app-id" })
  })

  it("reads Teams host bindings without Server Env", async () => {
    await createTeamsAdapterFromEnv({}, { cloudflare: { env: { TEAMS_APP_ID: "app-id", TEAMS_APP_PASSWORD: "app-password", TEAMS_APP_TENANT_ID: "tenant-id", TEAMS_API_URL: "https://smba.example" } } })
    expect(createTeamsAdapter).toHaveBeenCalledWith({ apiUrl: "https://smba.example", appId: "app-id", appPassword: "app-password", appTenantId: "tenant-id" })
  })

  it("prefers explicit Teams adapter options over host bindings", async () => {
    await createTeamsAdapterFromEnv({ appId: "option-app", appPassword: { unseal: () => "option-password" }, appType: "SingleTenant" }, { cloudflare: { env: { TEAMS_APP_ID: "env-app", TEAMS_APP_TENANT_ID: "env-tenant" } } })
    expect(createTeamsAdapter).toHaveBeenCalledWith({ appId: "option-app", appPassword: "option-password", appTenantId: "env-tenant", appType: "SingleTenant" })
  })

  it("builds the send adapter from Server Env once when options are omitted", async () => {
    installChannelServerEnv({ useServerEnv: () => ({ teams: { appId: "app-id", appPassword: "secret", appTenantId: "tenant" } }) })
    const connector = teamsConnector({ adapter: { userName: "Bot" } })
    await connector.send("a", { recipient: "teams:channel" })
    await connector.send("b", { recipient: "teams:channel" })
    expect(createTeamsAdapter).toHaveBeenCalledOnce()
    expect(createTeamsAdapter).toHaveBeenCalledWith({ appId: "app-id", appPassword: "secret", appTenantId: "tenant", userName: "Bot" })
  })
})

describe("Telegram adapter from Server Env", () => {
  it("skips unavailable Server Env for explicit Telegram send credentials", async () => {
    installChannelServerEnv(failingServerEnv())
    const adapter = { apiBaseUrl: "https://api.telegram.org", botToken: "bot-token" }
    await expect(telegramConnector({ adapter: () => createTelegramAdapterFromEnv(adapter) }).send("Hello", { recipient: "telegram:chat" })).resolves.toMatchObject({ id: "sent" })
    expect(createTelegramAdapter).toHaveBeenCalledWith(adapter)
  })

  it("unseals resolved Telegram options", async () => {
    installChannelServerEnv(failingServerEnv())
    await createTelegramAdapterFromEnv({ apiBaseUrl: "https://telegram.example", apiUrl: "https://telegram.example/api", botToken: { unseal: () => "option-token" }, userName: "option-bot" })
    expect(createTelegramAdapter).toHaveBeenCalledWith({ apiBaseUrl: "https://telegram.example", apiUrl: "https://telegram.example/api", botToken: "option-token", userName: "option-bot" })
  })

  it("reads omitted Telegram credentials from Server Env", async () => {
    installChannelServerEnv({ useServerEnv: () => ({ telegram: { botToken: "env-token" } }) })
    await createTelegramAdapterFromEnv({})
    expect(createTelegramAdapter).toHaveBeenCalledWith({ botToken: "env-token" })
  })
})

function storage() {
  const values = new Map<string, unknown>()
  const module = {
    kv: {
      get: async (key: string) => [null, values.get(key)],
      set: async (key: string, value: unknown) => { values.set(key, value); return [null] },
      delete: async (key: string) => { values.delete(key); return [null] },
    },
  }
  return { values, module }
}

it.each(["replacement", "removal"])("updates connector storage after KV %s, including an already used connector", async (reload) => {
  const first = storage()
  const second = storage()
  installChannelKV(first.module as never)
  let sent = 0
  const postMessage = vi.fn(async () => ({ id: String(++sent) }))
  const connector = slackConnector({ adapter: { postMessage } as never })
  const options = { recipient: "slack:C123", idempotencyKey: "same-event" }
  await connector.send("First", options)
  expect(first.values.size).toBe(1)

  installChannelKV(reload === "replacement" ? second.module as never : undefined)
  if (reload === "replacement") {
    await expect(connector.send("Second", options)).resolves.toMatchObject({ id: "2" })
    expect(second.values.size).toBe(1)
    expect(postMessage).toHaveBeenCalledTimes(2)
  }
  else {
    await expect(connector.send("Second", options)).rejects.toMatchObject({ code: "CHANNEL_CHAT_PACKAGE_MISSING", message: expect.stringContaining("Sending with slack() requires @vite-hub/kv to be installed.") })
    expect(postMessage).toHaveBeenCalledOnce()
  }
})
