import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { createGmailOAuthClient, gmail, gmailLabelPalette } from "../src/adapters.ts"
import { getGmailChannelConfig, getGmailMessage, installChannelServerEnv, listGmailHistory, readGmailSettings, createGmailChannelSyncProvider } from "../src/server/internal.ts"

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

describe("Gmail message body", () => {
  async function bodyText(mimeType: string, content: string, limit: number) {
    const client = async () => ({ id: "m1", threadId: "thread-1", payload: {
      mimeType, headers: [{ name: "Content-Type", value: `${mimeType}; charset=UTF-8` }], body: { data: Buffer.from(content).toString("base64url") },
    } })
    return (await getGmailMessage(client, "m1", limit))?.body
  }

  it.each([
    { name: "tags that never end", html: "<".repeat(300_000), text: "<".repeat(100) },
    { name: "tags that never end before a line break", html: `${"<a ".repeat(100_000)}<br>`, text: "<a ".repeat(34).slice(0, 100) },
    { name: "style blocks that never close", html: `Text${"<style>".repeat(150_000)}`, text: "Text" },
    { name: "blocks of each kind that never close", html: `Text${"<script><head><style>".repeat(50_000)}`, text: "Text" },
  ])("converts HTML with $name to text in linear time", async ({ html, text }) => {
    expect(await bodyText("text/html", html, 100)).toBe(text)
  })

  it("decodes only the start of a body that has more text than the limit", async () => {
    const atob = vi.spyOn(globalThis, "atob")
    onTestFinished(() => atob.mockRestore())
    expect(await bodyText("text/plain", "Line of text\r\n".repeat(400_000), 20)).toBe("Line of text\nLine of")
    expect(atob.mock.calls.map(([data]) => data.length)).toEqual([65_536])
  })

  it.each([
    [1, "\r\n"],
    [2, "\r\n"],
    [3, "\r\n"],
    [76, "\r\n"],
    [20_000, "\n"],
  ])("reads a long body whose base64 has a line break every %i characters", async (width, newline) => {
    const content = "Line of text\r\n".repeat(20_000)
    const data = Buffer.from(content).toString("base64").replace(new RegExp(`.{${width}}`, "g"), `$&${newline}`)
    const client = async () => ({ id: "m1", threadId: "thread-1", payload: { mimeType: "text/plain", body: { data } } })
    expect((await getGmailMessage(client, "m1", 20))?.body).toBe("Line of text\nLine of")
  })

  it.each([
    { name: "a multi-byte character", mimeType: "text/plain", content: `${" ".repeat(49_150)}a\u00E9b`, limit: 2, text: "a\u00E9" },
    { name: "an entity", mimeType: "text/html", content: `${" ".repeat(49_150)}a&nbsp;b`, limit: 2, text: "a " },
    { name: "a tag", mimeType: "text/html", content: `ab<a title="${"x".repeat(60_000)}">cd`, limit: 4, text: "ab c" },
    { name: "a style block", mimeType: "text/html", content: `ab<style>${"a{}".repeat(20_000)}</style>cd`, limit: 4, text: "ab c" },
  ])("reads more of the body when its decoded start ends inside $name", async ({ mimeType, content, limit, text }) => {
    expect(await bodyText(mimeType, content, limit)).toBe(text)
  })
})

describe("createGmailChannelSyncProvider()", () => {
  it("fetches colored label details with bounded concurrency and reuses planned labels in apply()", async () => {
    const labelNames = Array.from({ length: 14 }, (_, index) => `Label_${index + 1}`)
    const declared = Object.fromEntries(labelNames.map(name => [name, { color: { backgroundColor: "#000000", textColor: "#ffffff" } }]))
    let listCalls = 0
    let detailCalls = 0
    let inFlight = 0
    let maxInFlight = 0
    const provider = createGmailChannelSyncProvider({
      client: () => async (request) => {
        if (request.path === "labels") {
          listCalls += 1
          return { labels: labelNames.map((name, index) => ({ id: `L_${index + 1}`, labelListVisibility: "labelShow", messageListVisibility: "show", name, type: "user" })) }
        }
        if (request.path.startsWith("labels/")) {
          detailCalls += 1
          inFlight += 1
          if (inFlight > maxInFlight) maxInFlight = inFlight
          await new Promise(resolve => setTimeout(resolve, 10))
          inFlight -= 1
          const id = request.path.slice("labels/".length)
          const index = Number(id.slice(2)) - 1
          return { color: { backgroundColor: "#000000", textColor: "#ffffff" }, id, labelListVisibility: "labelShow", messageListVisibility: "show", name: labelNames[index]!, type: "user" }
        }
        if (request.path === "watch") return { expiration: String(Date.now() + 86_400_000), historyId: "200" }
        return {}
      },
      labels: declared,
      resourceKey: "gmail:test@example.com",
      topic: "projects/example/topics/mail",
    })

    const plan = await provider.plan({ fetch: globalThis.fetch, force: false })
    expect(listCalls).toBe(1)
    expect(detailCalls).toBe(14)
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(5)
    expect(Object.keys(plan.current.labels as Record<string, unknown>)).toEqual(labelNames)

    const applied = await provider.apply(plan, globalThis.fetch)
    expect(applied).toMatchObject({ labels: { created: [], updated: [] }, watch: { historyId: "200" } })
    expect(listCalls).toBe(1)
    expect(detailCalls).toBe(14)

    await provider.apply(plan, globalThis.fetch)
    expect(listCalls).toBe(2)
    expect(detailCalls).toBe(28)
  })
})
