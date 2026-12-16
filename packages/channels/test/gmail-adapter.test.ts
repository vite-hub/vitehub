import { afterEach, describe, expect, it } from "vitest"

import { createGmailOAuthClient, gmail, gmailLabelPalette } from "../src/adapters.ts"
import { getGmailChannelConfig, installChannelServerEnv, listGmailHistory, readGmailSettings } from "../src/server/internal.ts"

afterEach(() => {
  installChannelServerEnv(undefined)
})

describe("gmail()", () => {
  it("keeps the checked options behind a brand that other copies of the package read", () => {
    const client = async () => ({})
    const channel = gmail({ bodyLimit: 20, client, labels: { Work: { color: { backgroundColor: gmailLabelPalette[0]!, textColor: "#ffffff" }, description: "Work email" } } })
    expect(channel).toEqual({ kind: "gmail", channelCapabilities: expect.objectContaining({ send: false }) })
    expect(Object.getOwnPropertySymbols(channel).map(symbol => Symbol.keyFor(symbol))).toEqual(["vitehub.channels.gmail"])
    expect(getGmailChannelConfig(channel)).toMatchObject({ bodyLimit: 20, labels: { Work: { description: "Work email" } }, options: { client } })
    expect(getGmailChannelConfig({ kind: "gmail" })).toBeUndefined()
  })

  it("puts the fix on a bad option", () => {
    expect(() => gmail({ bodyLimit: 0 })).toThrow(expect.objectContaining({
      code: "CHANNEL_GMAIL_OPTIONS_INVALID",
      message: "gmail() bodyLimit must be a positive integer.",
      fix: expect.stringContaining("gmail()"),
    }))
    expect(() => gmail({ client: async () => ({}), connection: "google" })).toThrow("takes client or connection, not both.")
    expect(() => gmail({ connection: " " })).toThrow("connection must be the non-empty name of a Connection.")
  })

  it("reads settings from Server Env first, then from host variables", async () => {
    installChannelServerEnv({ useServerEnv: () => ({ gmail: { clientId: "env-client" } }) })
    const settings = await readGmailSettings({ cloudflare: { env: { GMAIL_CLIENT_ID: "host-client", GMAIL_REFRESH_TOKEN: "host-token" } } })
    expect(settings).toMatchObject({ clientId: "env-client", refreshToken: "host-token" })
  })
})

it("reports a refused Gmail OAuth refresh with a code, the HTTP status, and a fix", async () => {
  const fetch: typeof globalThis.fetch = async () => Response.json({ error: "invalid_grant" }, { status: 400 })
  const client = createGmailOAuthClient({ clientId: crypto.randomUUID(), clientSecret: "secret", refreshToken: "revoked" }, fetch)
  await expect(client({ method: "GET", path: "labels" })).rejects.toMatchObject({
    code: "CHANNEL_GMAIL_OAUTH_REFRESH_FAILED",
    message: "Google OAuth token refresh failed with HTTP 400: invalid_grant.",
    status: 400,
    fix: expect.stringContaining("refresh token"),
  })
})

describe("listGmailHistory()", () => {
  it("reports which added messages history already lists under INBOX, without changing ids", async () => {
    const client = async () => ({ historyId: "9", nextPageToken: "next", history: [
      { messagesAdded: [{ message: { id: "inbox", labelIds: ["INBOX", "UNREAD"] } }, { message: { id: "sent", labelIds: ["SENT"] } }] },
      { messagesAdded: [{ message: { id: "unknown" } }, { message: { id: "empty", labelIds: [] } }] },
      {},
    ] })
    await expect(listGmailHistory(client, { startHistoryId: "1" })).resolves.toEqual({
      historyId: "9", ids: ["inbox", "sent", "unknown", "empty"], inboxIds: ["inbox"], nextPageToken: "next",
    })
  })
})
