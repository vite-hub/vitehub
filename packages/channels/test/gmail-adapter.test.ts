import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { createGmailOAuthClient, gmail, gmailLabelPalette } from "../src/adapters.ts"
import { createGmailChannelSyncProvider, createGmailConnectionClient, getGmailChannelConfig, getGmailMessage, getGmailMessageLabelsSettled, getGmailMessages, getGmailMessagesSettled, installChannelServerEnv, listGmailHistory, modifyGmailMessage, readGmailSettings, verifyGoogleOidcToken } from "../src/server/internal.ts"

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
    const queries: unknown[] = []
    const client = async (request: { query?: Record<string, unknown> }) => {
      queries.push(request.query)
      return { historyId: "9", nextPageToken: "next", history: [
        { messagesAdded: [{ message: { id: "inbox", labelIds: ["INBOX", "UNREAD"] } }, { message: { id: "sent", labelIds: ["SENT"] } }] },
        { messagesAdded: [{ message: { id: "unknown" } }, { message: { id: "empty", labelIds: [] } }] },
        {},
      ] }
    }
    await expect(listGmailHistory(client, { startHistoryId: "1" })).resolves.toEqual({
      historyId: "9", ids: ["inbox", "sent", "unknown", "empty"], inboxIds: ["inbox"], nextPageToken: "next",
    })
    expect(queries).toEqual([{
      fields: "history(messagesAdded(message(id,labelIds))),historyId,nextPageToken",
      historyTypes: ["messageAdded"],
      maxResults: 500,
      pageToken: undefined,
      startHistoryId: "1",
    }])
  })

  it("rejects malformed history payloads", async () => {
    const client = async () => ({ historyId: "9", history: [{ messagesAdded: [{ message: { id: 123 } }] }] })
    await expect(listGmailHistory(client, { startHistoryId: "1" })).rejects.toMatchObject({ code: "CHANNEL_GMAIL_RESPONSE_INVALID" })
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

  function trackDecodedChunks(): number[] {
    const lengths: number[] = []
    const nativeFromBase64: unknown = Reflect.get(Uint8Array, "fromBase64")
    if (typeof nativeFromBase64 === "function") {
      const descriptor = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64")
      Object.defineProperty(Uint8Array, "fromBase64", {
        configurable: true,
        writable: true,
        value(this: unknown, data: string, options?: { alphabet?: "base64" | "base64url" }) {
          lengths.push(data.length)
          return Reflect.apply(nativeFromBase64, this, [data, options])
        },
      })
      onTestFinished(() => {
        if (descriptor) Object.defineProperty(Uint8Array, "fromBase64", descriptor)
        else Reflect.deleteProperty(Uint8Array, "fromBase64")
      })
      return lengths
    }
    const originalAtob = globalThis.atob
    const atobSpy = vi.spyOn(globalThis, "atob").mockImplementation((data: string) => {
      lengths.push(data.length)
      return originalAtob(data)
    })
    onTestFinished(() => atobSpy.mockRestore())
    return lengths
  }

  describe("authentication and calendar", () => {
    const gmailResult = "mx.google.com; spf=pass smtp.mailfrom=a@b.example; dkim=pass header.i=@b.example; dmarc=pass header.from=b.example"
    const fetchMessage = (headers: { name: string, value: string }[], parts: object[] = []) => getGmailMessage(async () => ({ id: "m1", threadId: "t1", payload: {
      mimeType: "multipart/mixed", headers, parts: [{ mimeType: "text/plain", body: { data: Buffer.from("hello").toString("base64url") } }, ...parts],
    } }), "m1", 100)

    it("reads the results Gmail added at the top and ignores a header the sender wrote below it", async () => {
      const message = await fetchMessage([
        { name: "Authentication-Results", value: "mx.google.com; spf=fail; dkim=none; dmarc=fail header.from=bank.example" },
        { name: "Authentication-Results", value: gmailResult },
      ])
      expect(message?.authentication).toEqual({ dkim: "none", dmarc: "fail", spf: "fail" })
      expect(message?.headers).not.toHaveProperty("authentication-results")
    })

    it("does not trust a top header from another server or text inside an earlier result", async () => {
      expect((await fetchMessage([{ name: "Authentication-Results", value: "mail.attacker.example; dmarc=pass" }, { name: "Authentication-Results", value: gmailResult }]))?.authentication).toBeUndefined()
      expect((await fetchMessage([{ name: "Authentication-Results", value: 'mx.google.com; spf=pass smtp.mailfrom="x;dmarc=pass"@b.example; dkim=none; dmarc=fail' }]))?.authentication).toEqual({ dkim: "none", dmarc: "fail", spf: "pass" })
      expect((await fetchMessage([{ name: "Subject", value: "x" }]))?.authentication).toBeUndefined()
    })

    it("marks messages with a calendar part or an ics attachment", async () => {
      expect((await fetchMessage([], [{ mimeType: "text/calendar", body: { data: "QkVHSU4" } }]))?.calendar).toBe(true)
      expect((await fetchMessage([], [{ mimeType: "application/octet-stream", filename: "Invite.ICS", body: { attachmentId: "a1", size: 3 } }]))?.calendar).toBe(true)
      expect(await fetchMessage([])).not.toHaveProperty("calendar")
    })
  })

  it("decodes only the start of a body that has more text than the limit", async () => {
    const decodedLengths = trackDecodedChunks()
    const validPrefix = Buffer.from("Line of text\r\n".repeat(10_000)).toString("base64url").slice(0, 65_536)
    const client = async () => ({ id: "m1", threadId: "thread-1", payload: {
      mimeType: "text/plain",
      headers: [{ name: "Content-Type", value: "text/plain; charset=UTF-8" }],
      body: { data: `${validPrefix}${"!".repeat(100_000)}` },
    } })
    expect((await getGmailMessage(client, "m1", 20))?.body).toBe("Line of text\nLine of")
    expect(decodedLengths).toEqual([65_536])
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

  it("keeps <header> content intact while stripping <head>, <style>, <script>, and handling unclosed <script>", async () => {
    const html = `<html><head><title>Meta</title><style>body{color:red}</style></head><body><header><nav>Top Nav</nav></header><p>Main body</p><head><title>Quoted</title></head><script>ignored()</script><script>tail`
    expect(await bodyText("text/html", html, 200)).toBe("Top Nav Main body\ntail")
  })

  it("does not re-decode a large HTML email past its first chunk because of a <header> element", async () => {
    const decodedLengths = trackDecodedChunks()
    const html = `<header>Banner text</header><main>${"<p>Body paragraph content.</p>".repeat(4_000)}</main>`
    const validPrefix = Buffer.from(html).toString("base64url").slice(0, 65_536)
    const client = async () => ({ id: "m1", threadId: "thread-1", payload: {
      mimeType: "text/html",
      headers: [{ name: "Content-Type", value: "text/html; charset=UTF-8" }],
      body: { data: `${validPrefix}${"!".repeat(100_000)}` },
    } })
    expect((await getGmailMessage(client, "m1", 30))?.body).toBe("Banner text Body paragraph con")
    expect(decodedLengths).toEqual([65_536])
  })

  it("uses native Uint8Array.fromBase64 when available for both base64url and standard base64", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64")
    const calls: { alphabet: string | undefined, length: number }[] = []
    Object.defineProperty(Uint8Array, "fromBase64", {
      configurable: true,
      writable: true,
      value(data: string, options?: { alphabet?: "base64" | "base64url" }) {
        calls.push({ alphabet: options?.alphabet, length: data.length })
        const buf = Buffer.from(data, options?.alphabet === "base64url" ? "base64url" : "base64")
        return new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
      },
    })
    onTestFinished(() => {
      if (descriptor) Object.defineProperty(Uint8Array, "fromBase64", descriptor)
      else Reflect.deleteProperty(Uint8Array, "fromBase64")
    })
    const urlClient = async () => ({ id: "m1", threadId: "t1", payload: { mimeType: "text/plain", body: { data: Buffer.from("Hello?>world").toString("base64url") } } })
    expect((await getGmailMessage(urlClient, "m1", 50))?.body).toBe("Hello?>world")
    const stdClient = async () => ({ id: "m2", threadId: "t2", payload: { mimeType: "text/plain", body: { data: Buffer.from("Hello?>world").toString("base64") } } })
    expect((await getGmailMessage(stdClient, "m2", 50))?.body).toBe("Hello?>world")
    expect(calls.map(call => call.alphabet)).toEqual(["base64url", "base64"])
  })

  it.each([
    { name: "missing threadId", payload: { id: "m1" } },
    { name: "non-string labelId", payload: { id: "m1", labelIds: [1], threadId: "t1" } },
    { name: "invalid header entry", payload: { id: "m1", payload: { headers: [{ name: "From", value: 42 }] }, threadId: "t1" } },
    { name: "non-numeric part size", payload: { id: "m1", payload: { body: { size: "10" } }, threadId: "t1" } },
  ])("rejects malformed Gmail message JSON ($name)", async ({ payload }) => {
    const client = async () => payload
    await expect(getGmailMessage(client, "m1", 100)).rejects.toMatchObject({ code: "CHANNEL_GMAIL_RESPONSE_INVALID" })
  })

  it("throws on malformed base64url body payloads", async () => {
    const client = async () => ({ id: "m1", threadId: "t1", payload: { body: { data: "!!!not-base64!!!" }, mimeType: "text/plain" } })
    await expect(getGmailMessage(client, "m1", 100)).rejects.toThrow()
  })
})

describe("Gmail OIDC key caching and label lookups", () => {
  async function createSignedJwt(privateKey: Parameters<typeof crypto.subtle.sign>[1], kid: string, audience: string, serviceAccount: string) {
    const now = Math.floor(Date.now() / 1000)
    const header = Buffer.from(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })).toString("base64url")
    const payload = Buffer.from(JSON.stringify({
      aud: audience,
      email: serviceAccount,
      email_verified: true,
      exp: now + 3600,
      iat: now,
      iss: "https://accounts.google.com",
    })).toString("base64url")
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${header}.${payload}`))
    return `${header}.${payload}.${Buffer.from(new Uint8Array(signature)).toString("base64url")}`
  }

  it("caches imported RSA keys, dedupes concurrent JWKS fetches, rejects bad signatures, and handles rotated kids", async () => {
    const first = await crypto.subtle.generateKey(
      { hash: "SHA-256", modulusLength: 2048, name: "RSASSA-PKCS1-v1_5", publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    )
    const second = await crypto.subtle.generateKey(
      { hash: "SHA-256", modulusLength: 2048, name: "RSASSA-PKCS1-v1_5", publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    )
    const jwk1 = await crypto.subtle.exportKey("jwk", first.publicKey)
    const jwk2 = await crypto.subtle.exportKey("jwk", second.publicKey)
    const audience = "https://mail.example.com/webhooks/gmail"
    const serviceAccount = "push@example.iam.gserviceaccount.com"
    let rotated = false
    let certsFetches = 0
    const fetchImpl: typeof globalThis.fetch = async () => {
      certsFetches++
      await new Promise(resolve => setTimeout(resolve, 10))
      return Response.json({
        keys: rotated
          ? [{ ...jwk1, alg: "RS256", kid: "kid-1", use: "sig" }, { ...jwk2, alg: "RS256", kid: "kid-2", use: "sig" }]
          : [{ ...jwk1, alg: "RS256", kid: "kid-1", use: "sig" }],
      })
    }
    const importSpy = vi.spyOn(crypto.subtle, "importKey")
    onTestFinished(() => importSpy.mockRestore())

    const token1 = await createSignedJwt(first.privateKey, "kid-1", audience, serviceAccount)
    const badSigToken = await createSignedJwt(second.privateKey, "kid-1", audience, serviceAccount)
    const results = await Promise.all(Array.from({ length: 5 }, () => verifyGoogleOidcToken(token1, { audience, fetch: fetchImpl, serviceAccount })))
    expect(results).toEqual([undefined, undefined, undefined, undefined, undefined])
    expect(certsFetches).toBe(1)
    expect(importSpy).toHaveBeenCalledTimes(1)
    await expect(verifyGoogleOidcToken(badSigToken, { audience, fetch: fetchImpl, serviceAccount })).resolves.toBe("invalid signature")
    expect(importSpy).toHaveBeenCalledTimes(1)

    rotated = true
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000)
    onTestFinished(() => nowSpy.mockRestore())
    const token2 = await createSignedJwt(second.privateKey, "kid-2", audience, serviceAccount)
    await expect(verifyGoogleOidcToken(token2, { audience, fetch: fetchImpl, serviceAccount })).resolves.toBeUndefined()
    expect(certsFetches).toBe(2)
    expect(importSpy).toHaveBeenCalledTimes(2)
  })

  it("dedupes concurrent label list fetches and skips GET labels for system labels", async () => {
    let labelFetches = 0
    const modifies: unknown[] = []
    const client = async (request: { body?: Record<string, unknown>, method: string, path: string }) => {
      if (request.path === "labels") {
        labelFetches++
        await new Promise(resolve => setTimeout(resolve, 10))
        return { labels: [{ id: "Label_1", name: "Work" }, { id: "Label_2", name: "Receipts" }] }
      }
      if (request.path === "messages/m1/modify") modifies.push(request.body)
      return {}
    }
    await modifyGmailMessage(client, "m1", { addLabels: ["STARRED"], removeLabels: ["INBOX", "UNREAD"] }, {})
    expect(labelFetches).toBe(0)
    await modifyGmailMessage(client, "m1", { addLabels: ["Work"], removeLabels: ["Receipts"] }, {})
    await modifyGmailMessage(client, "m1", { addLabels: ["Receipts"], currentLabelIds: ["Label_2"], removeLabels: ["Work"] }, {})
    expect(labelFetches).toBe(1)
    expect(modifies).toEqual([
      { addLabelIds: ["STARRED"], removeLabelIds: ["INBOX", "UNREAD"] },
      { addLabelIds: ["Label_1"], removeLabelIds: ["Label_2"] },
    ])
  })

  it("refreshes the label list at most once per gmailLabelIds call when multiple labels are missing", async () => {
    let labelFetches = 0
    const client = async (request: { method: string, path: string }) => {
      if (request.path === "labels") {
        labelFetches += 1
        return { labels: [{ id: "Label_1", name: "Keep" }] }
      }
      return {}
    }
    await modifyGmailMessage(client, "m1", {
      addLabels: ["Keep"],
      currentLabelIds: [],
      removeLabels: ["Missing1", "Missing2", "Missing3", "Missing4", "Missing5"],
    }, {})
    expect(labelFetches).toBe(2)

    await modifyGmailMessage(client, "m2", {
      addLabels: ["Keep"],
      currentLabelIds: [],
      removeLabels: ["Missing1", "Missing2", "Missing3"],
    }, {})
    expect(labelFetches).toBe(3)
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

describe("Gmail HTTP Batch API", () => {
  function parseRequestParts(body: string, contentType: string): Array<{ contentId: string, method: string, path: string }> {
    const match = /boundary=([^\s;]+)/i.exec(contentType)
    const boundary = match![1]!.replace(/^"|"$/g, "")
    return body.split(`--${boundary}`).slice(1, -1).map((part, index) => {
      const normalized = part.replace(/\r\n/g, "\n").trim()
      const [outerHeaders = "", inner = ""] = normalized.split("\n\n")
      const cidMatch = /^content-id:\s*<?([^>\n]+)>?/im.exec(outerHeaders)
      const [method = "GET", path = ""] = (inner.split("\n")[0] ?? "").split(" ")
      return { contentId: cidMatch?.[1]?.trim() ?? `item-${index}`, method, path }
    })
  }

  function buildBatchResponse(
    parts: Array<{ body: unknown, contentId?: string, status: number }>,
    options: { boundary?: string, lineEnding?: "\n" | "\r\n", quoteBoundary?: boolean } = {},
  ): Response {
    const boundary = options.boundary ?? "batch_test_boundary"
    const nl = options.lineEnding ?? "\r\n"
    const chunks = parts.map(part => [
      `--${boundary}`,
      "Content-Type: application/http",
      ...(part.contentId ? [`Content-ID: ${part.contentId}`] : []),
      "",
      `HTTP/1.1 ${part.status} ${part.status === 200 ? "OK" : "Error"}`,
      "Content-Type: application/json; charset=UTF-8",
      "",
      part.body === undefined ? "" : JSON.stringify(part.body),
    ].join(nl))
    const body = `${chunks.join(nl)}${nl}--${boundary}--${nl}`
    const headerBoundary = options.quoteBoundary ? `"${boundary}"` : boundary
    return new Response(body, { headers: { "content-type": `multipart/mixed; boundary=${headerBoundary}` }, status: 200 })
  }

  function rawApiMessage(id: string, subject: string, text: string) {
    return {
      id,
      internalDate: "1782000000000",
      labelIds: ["INBOX"],
      payload: {
        body: { data: Buffer.from(text, "utf8").toString("base64url") },
        headers: [{ name: "Subject", value: subject }, { name: "From", value: "ada@example.com" }],
        mimeType: "text/plain",
      },
      snippet: subject,
      threadId: `thread-${id}`,
    }
  }

  it("batches 50 getGmailMessages calls into 3 multipart POST chunks of 20 and preserves order", async () => {
    let batchCalls = 0
    let singleCalls = 0
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "tok", expires_in: 3600 })
      if (url.pathname === "/batch/gmail/v1" && init?.method === "POST") {
        batchCalls += 1
        const reqParts = parseRequestParts(String(init.body ?? ""), new Headers(init.headers).get("content-type") ?? "")
        return buildBatchResponse(reqParts.map(part => {
          const id = decodeURIComponent(new URL(part.path, "https://gmail.googleapis.com").pathname.replace("/gmail/v1/users/me/messages/", ""))
          return { body: rawApiMessage(id, `Subject ${id}`, `Body ${id}`), contentId: `<response-${part.contentId}>`, status: 200 }
        }))
      }
      singleCalls += 1
      return Response.json({ error: { message: "Unexpected single call" } }, { status: 500 })
    }
    const client = createGmailOAuthClient({ clientId: "c", clientSecret: "s", refreshToken: "r" }, fetchImpl)
    const ids = Array.from({ length: 50 }, (_, i) => `m${i + 1}`)
    const messages = await getGmailMessages(client, ids, 1000)
    expect(batchCalls).toBe(3)
    expect(singleCalls).toBe(0)
    expect(messages.map(message => message.id)).toEqual(ids)
    expect(messages[49]?.subject).toBe("Subject m50")
  })

  it("batches 14 colored label detail lookups in planLabels into 1 multipart POST", async () => {
    const labelNames = Array.from({ length: 14 }, (_, i) => `Label_${i + 1}`)
    const declared = Object.fromEntries(labelNames.map(name => [name, { color: { backgroundColor: "#000000", textColor: "#ffffff" } }]))
    let batchCalls = 0
    let singleDetailCalls = 0
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "tok", expires_in: 3600 })
      if (url.pathname === "/gmail/v1/users/me/labels") {
        return Response.json({ labels: labelNames.map((name, i) => ({ id: `L_${i + 1}`, labelListVisibility: "labelShow", messageListVisibility: "show", name, type: "user" })) })
      }
      if (url.pathname === "/batch/gmail/v1" && init?.method === "POST") {
        batchCalls += 1
        const reqParts = parseRequestParts(String(init.body ?? ""), new Headers(init.headers).get("content-type") ?? "")
        return buildBatchResponse(reqParts.map(part => {
          const id = decodeURIComponent(new URL(part.path, "https://gmail.googleapis.com").pathname.replace("/gmail/v1/users/me/labels/", ""))
          const idx = Number(id.slice(2)) - 1
          return {
            body: { color: { backgroundColor: "#000000", textColor: "#ffffff" }, id, labelListVisibility: "labelShow", messageListVisibility: "show", name: labelNames[idx]!, type: "user" },
            contentId: `<response-${part.contentId}>`,
            status: 200,
          }
        }))
      }
      if (url.pathname.startsWith("/gmail/v1/users/me/labels/")) singleDetailCalls += 1
      return Response.json({}, { status: 404 })
    }
    const provider = createGmailChannelSyncProvider({
      client: () => createGmailOAuthClient({ clientId: "c", clientSecret: "s", refreshToken: "r" }, fetchImpl),
      labels: declared,
      resourceKey: "gmail:batch@example.com",
    })
    const plan = await provider.plan({ fetch: globalThis.fetch, force: false })
    expect(plan.action).toBe("none")
    expect(batchCalls).toBe(1)
    expect(singleDetailCalls).toBe(0)
    expect(Object.keys(plan.current.labels as Record<string, unknown>)).toEqual(labelNames)
  })

  it.each(["\r\n", "\n"] as const)("parses %j multipart batch responses with quoted boundary, out-of-order Content-IDs, UTF-8 multibyte text, and per-part 404", async (lineEnding) => {
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "tok", expires_in: 3600 })
      if (url.pathname === "/batch/gmail/v1") {
        const reqParts = parseRequestParts(String(init?.body ?? ""), new Headers(init?.headers).get("content-type") ?? "")
        expect(reqParts).toHaveLength(3)
        return buildBatchResponse([
          { body: rawApiMessage("m3", "日本語 🚀", "こんにちは 世界 — résumé"), contentId: "<response-item-2>", status: 200 },
          { body: { error: { code: 404, message: "Not Found" } }, contentId: "<response-item-1>", status: 404 },
          { body: rawApiMessage("m1", "Café €10", "Crème brûlée €10"), contentId: "<response-item-0>", status: 200 },
        ], { lineEnding, quoteBoundary: true })
      }
      throw new Error(`Unexpected ${url}`)
    }
    const client = createGmailOAuthClient({ clientId: "c", clientSecret: "s", refreshToken: "r" }, fetchImpl)
    const messages = await getGmailMessages(client, ["m1", "m2", "m3"], 1000)
    expect(messages.map(message => [message.id, message.subject, message.body])).toEqual([
      ["m1", "Café €10", "Crème brûlée €10"],
      ["m3", "日本語 🚀", "こんにちは 世界 — résumé"],
    ])
  })

  it.each([429, 500])("throws CHANNEL_GMAIL_REQUEST_FAILED with status %i on a failing batch part", async (status) => {
    const fetchImpl: typeof globalThis.fetch = async (input) => {
      const url = new URL(String(input))
      if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "tok", expires_in: 3600 })
      return buildBatchResponse([
        { body: rawApiMessage("m1", "Ok", "Body"), contentId: "<response-item-0>", status: 200 },
        { body: { error: { code: status, message: status === 429 ? "Rate Limit Exceeded" : "Backend Error" } }, contentId: "<response-item-1>", status },
      ])
    }
    const client = createGmailOAuthClient({ clientId: "c", clientSecret: "s", refreshToken: "r" }, fetchImpl)
    await expect(getGmailMessages(client, ["m1", "m2"], 1000)).rejects.toMatchObject({
      code: "CHANNEL_GMAIL_REQUEST_FAILED",
      status,
    })
  })

  it.each([429, 403])("rethrows outer quota errors (%i) without fanning out to individual GETs", async (status) => {
    let singleCalls = 0
    const fetchImpl: typeof globalThis.fetch = async (input) => {
      const url = new URL(String(input))
      if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "tok", expires_in: 3600 })
      if (url.pathname === "/batch/gmail/v1") {
        return Response.json({ error: { code: status, errors: [{ reason: "userRateLimitExceeded" }], message: "Too Many Requests" } }, { status })
      }
      singleCalls += 1
      return Response.json(rawApiMessage("m1", "Ok", "Body"))
    }
    const client = createGmailOAuthClient({ clientId: "c", clientSecret: "s", refreshToken: "r" }, fetchImpl)
    await expect(getGmailMessages(client, ["m1", "m2"], 1000)).rejects.toMatchObject({
      code: "CHANNEL_GMAIL_REQUEST_FAILED",
      status,
    })
    expect(singleCalls).toBe(0)
  })

  it.each(["CONNECTIONS_DENIED", "CONNECTIONS_APPROVAL_REQUIRED", "HTTP_403"] as const)(
    "falls back seamlessly to individual GETs when a Connection rejects batch POST (%s)",
    async (mode) => {
      let batchAttempts = 0
      const gets: string[] = []
      const client = createGmailConnectionClient({
        async fetch(input, init) {
          const url = new URL(input)
          if (url.pathname === "/batch/gmail/v1" && init.method === "POST") {
            batchAttempts += 1
            if (mode === "HTTP_403") return Response.json({ error: { code: 403, message: "Forbidden" } }, { status: 403 })
            throw Object.assign(new Error("Write denied"), { code: mode })
          }
          const id = decodeURIComponent(url.pathname.replace("/gmail/v1/users/me/messages/", ""))
          gets.push(id)
          return Response.json(rawApiMessage(id, `Fallback ${id}`, `Body ${id}`))
        },
      }, "google")
      const messages = await getGmailMessages(client, ["m1", "m2", "m3"], 1000)
      expect(batchAttempts).toBe(1)
      expect(gets).toEqual(["m1", "m2", "m3"])
      expect(messages.map(message => message.id)).toEqual(["m1", "m2", "m3"])
    },
  )

  it("retries only unauthorized Connection parts as individual GETs", async () => {
    const gets: string[] = []
    const client = createGmailConnectionClient({
      async fetch(input, init) {
        if (init.method === "POST") return buildBatchResponse([
          { body: rawApiMessage("m1", "One", "Body 1"), status: 200 },
          { body: { error: { code: 401 } }, status: 401 },
        ])
        gets.push(new URL(input).pathname)
        return Response.json(rawApiMessage("m2", "Two", "Body 2"))
      },
    }, "google")
    const messages = await getGmailMessages(client, ["m1", "m2"], 1000)
    expect(gets).toEqual(["/gmail/v1/users/me/messages/m2"])
    expect(messages.map(message => message.id)).toEqual(["m1", "m2"])
  })

  it.each(["envelope", "part"])("refreshes the OAuth token once when a batch %s answers 401", async (source) => {
    let tokenCount = 0
    let batchAttempts = 0
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.href === "https://oauth2.googleapis.com/token") {
        tokenCount += 1
        return Response.json({ access_token: `tok-${tokenCount}`, expires_in: 3600 })
      }
      batchAttempts += 1
      if (batchAttempts === 1 && source === "part") {
        return buildBatchResponse([
          { body: rawApiMessage("m1", "One", "Body 1"), status: 200 },
          { body: { error: { code: 401, message: "Expired" } }, status: 401 },
        ])
      }
      if (batchAttempts === 1) return Response.json({ error: { code: 401, message: "Expired" } }, { status: 401 })
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok-2")
      return buildBatchResponse([
        { body: rawApiMessage("m1", "One", "Body 1"), contentId: "<response-item-0>", status: 200 },
        { body: rawApiMessage("m2", "Two", "Body 2"), contentId: "<response-item-1>", status: 200 },
      ])
    }
    const client = createGmailOAuthClient({ clientId: `c-401-${source}`, clientSecret: "s", refreshToken: "r" }, fetchImpl)
    const messages = await getGmailMessages(client, ["m1", "m2"], 1000)
    expect(tokenCount).toBe(2)
    expect(batchAttempts).toBe(2)
    expect(messages.map(message => message.id)).toEqual(["m1", "m2"])
  })

  it("batches getGmailMessageLabelsSettled in chunks of 50 and isolates per-part 404, 429, and 500 responses", async () => {
    let batchCalls = 0
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "tok", expires_in: 3600 })
      if (url.pathname === "/batch/gmail/v1") {
        batchCalls += 1
        const reqParts = parseRequestParts(String(init?.body ?? ""), new Headers(init?.headers).get("content-type") ?? "")
        return buildBatchResponse(reqParts.map((part) => {
          const id = decodeURIComponent(new URL(part.path, "https://gmail.googleapis.com").pathname.replace("/gmail/v1/users/me/messages/", ""))
          if (id === "m2") return { body: { error: { code: 404, message: "Not Found" } }, contentId: `<response-${part.contentId}>`, status: 404 }
          if (id === "m3") return { body: { error: { code: 429, message: "Too Many Requests" } }, contentId: `<response-${part.contentId}>`, status: 429 }
          if (id === "m4") return { body: { error: { code: 500, message: "Backend Error" } }, contentId: `<response-${part.contentId}>`, status: 500 }
          if (id === "m5") return { body: {}, contentId: `<response-${part.contentId}>`, status: 200 }
          return { body: { labelIds: ["INBOX"] }, contentId: `<response-${part.contentId}>`, status: 200 }
        }))
      }
      throw new Error(`Unexpected ${url}`)
    }
    const client = createGmailOAuthClient({ clientId: "c-min-batch", clientSecret: "s", refreshToken: "r" }, fetchImpl)
    const ids = Array.from({ length: 60 }, (_, i) => `m${i + 1}`)
    const results = await getGmailMessageLabelsSettled(client, ids)
    expect(batchCalls).toBe(2)
    expect(results).toHaveLength(60)
    expect(results[0]).toEqual({ status: "fulfilled", value: ["INBOX"] })
    expect(results[1]).toEqual({ status: "fulfilled", value: undefined })
    expect(results[2]).toMatchObject({ reason: { code: "CHANNEL_GMAIL_REQUEST_FAILED", status: 429 }, status: "rejected" })
    expect(results[3]).toMatchObject({ reason: { code: "CHANNEL_GMAIL_REQUEST_FAILED", status: 500 }, status: "rejected" })
    expect(results[4]).toEqual({ status: "fulfilled", value: [] })
    expect(results[59]).toEqual({ status: "fulfilled", value: ["INBOX"] })
  })

  it("isolates per-part 404, 500, and malformed payloads in getGmailMessagesSettled without failing healthy parts", async () => {
    const fetchImpl: typeof globalThis.fetch = async (input) => {
      const url = new URL(String(input))
      if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "tok", expires_in: 3600 })
      return buildBatchResponse([
        { body: rawApiMessage("m1", "One", "Body 1"), contentId: "<response-item-0>", status: 200 },
        { body: { error: { code: 404, message: "Gone" } }, contentId: "<response-item-1>", status: 404 },
        { body: { error: { code: 500, message: "Fail" } }, contentId: "<response-item-2>", status: 500 },
        { body: { id: "m4" }, contentId: "<response-item-3>", status: 200 },
        { body: rawApiMessage("m5", "Five", "Body 5"), contentId: "<response-item-4>", status: 200 },
      ])
    }
    const client = createGmailOAuthClient({ clientId: "c-full-settled", clientSecret: "s", refreshToken: "r" }, fetchImpl)
    const results = await getGmailMessagesSettled(client, ["m1", "m2", "m3", "m4", "m5"], 1000)
    expect(results[0]).toMatchObject({ status: "fulfilled", value: { id: "m1" } })
    expect(results[1]).toEqual({ status: "fulfilled", value: undefined })
    expect(results[2]).toMatchObject({ reason: { code: "CHANNEL_GMAIL_REQUEST_FAILED", status: 500 }, status: "rejected" })
    expect(results[3]).toMatchObject({ reason: { code: "CHANNEL_GMAIL_RESPONSE_INVALID" }, status: "rejected" })
    expect(results[4]).toMatchObject({ status: "fulfilled", value: { id: "m5" } })
  })

  it("batches label create, update, and hide mutations in apply() and recovers from 409 conflicts", async () => {
    let batchPosts = 0
    let labelListGets = 0
    const createdMethods: string[] = []
    const patchedPaths: string[] = []
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "tok", expires_in: 3600 })
      if (url.pathname === "/gmail/v1/users/me/labels" && (init?.method ?? "GET") === "GET") {
        labelListGets += 1
        if (labelListGets === 1) {
          return Response.json({
            labels: [
              { id: "L_upd_1", labelListVisibility: "labelHide", messageListVisibility: "hide", name: "ExistingA", type: "user" },
              { id: "L_upd_2", labelListVisibility: "labelHide", messageListVisibility: "hide", name: "ExistingB", type: "user" },
              { id: "L_old_1", labelListVisibility: "labelShow", messageListVisibility: "show", name: "UnmanagedA", type: "user" },
            ],
          })
        }
        return Response.json({
          labels: [
            { id: "L_new_1", labelListVisibility: "labelShow", messageListVisibility: "show", name: "NewA", type: "user" },
            { id: "L_new_2", labelListVisibility: "labelShow", messageListVisibility: "show", name: "NewB", type: "user" },
          ],
        })
      }
      if (url.pathname === "/batch/gmail/v1" && init?.method === "POST") {
        batchPosts += 1
        const reqParts = parseRequestParts(String(init.body ?? ""), new Headers(init.headers).get("content-type") ?? "")
        return buildBatchResponse(reqParts.map((part, idx) => {
          if (part.method === "POST") {
            createdMethods.push(part.path)
            if (idx === 1) {
              return { body: { error: { code: 409, message: "Label name exists" } }, contentId: `<response-${part.contentId}>`, status: 409 }
            }
            return { body: { id: `L_created_${idx}`, name: "NewA", type: "user" }, contentId: `<response-${part.contentId}>`, status: 200 }
          }
          patchedPaths.push(part.path)
          return { body: { id: `L_patched_${idx}`, name: `Patched_${idx}`, type: "user" }, contentId: `<response-${part.contentId}>`, status: 200 }
        }))
      }
      throw new Error(`Unexpected ${init?.method} ${url}`)
    }

    const client = createGmailOAuthClient({ clientId: "c-label-batch", clientSecret: "s", refreshToken: "r" }, fetchImpl)
    const provider = createGmailChannelSyncProvider({
      client: () => client,
      hideUnmanagedLabels: true,
      labels: {
        ExistingA: { labelListVisibility: "labelShow", messageListVisibility: "show" },
        ExistingB: { labelListVisibility: "labelShow", messageListVisibility: "show" },
        NewA: { labelListVisibility: "labelShow", messageListVisibility: "show" },
        NewB: { labelListVisibility: "labelShow", messageListVisibility: "show" },
      },
      resourceKey: "gmail:label-batch@example.com",
    })

    const plan = await provider.plan({ fetch: globalThis.fetch, force: false })
    expect(plan.action).toBe("update")
    const applied = await provider.apply(plan, globalThis.fetch)
    expect(batchPosts).toBe(2)
    expect(labelListGets).toBe(2)
    expect(createdMethods).toHaveLength(2)
    expect(patchedPaths).toEqual([
      "/gmail/v1/users/me/labels/L_upd_1",
      "/gmail/v1/users/me/labels/L_upd_2",
      "/gmail/v1/users/me/labels/L_old_1",
    ])
    expect(applied).toEqual({
      labels: {
        created: ["NewA", "NewB"],
        hidden: ["UnmanagedA"],
        updated: ["ExistingA", "ExistingB"],
      },
    })
  })

  it("rethrows 409 during batched label creation when refresh does not find the conflicted label", async () => {
    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "tok", expires_in: 3600 })
      if (url.pathname === "/gmail/v1/users/me/labels") return Response.json({ labels: [] })
      if (url.pathname === "/batch/gmail/v1" && init?.method === "POST") {
        const reqParts = parseRequestParts(String(init.body ?? ""), new Headers(init.headers).get("content-type") ?? "")
        return buildBatchResponse(reqParts.map((part, idx) =>
          idx === 0
            ? { body: { id: "L_1", name: "First", type: "user" }, contentId: `<response-${part.contentId}>`, status: 200 }
            : { body: { error: { code: 409, message: "Label name exists" } }, contentId: `<response-${part.contentId}>`, status: 409 },
        ))
      }
      throw new Error(`Unexpected ${url}`)
    }
    const client = createGmailOAuthClient({ clientId: "c-label-409-miss", clientSecret: "s", refreshToken: "r" }, fetchImpl)
    const provider = createGmailChannelSyncProvider({
      client: () => client,
      labels: { First: {}, Second: {} },
      resourceKey: "gmail:label-409-miss@example.com",
    })
    const plan = await provider.plan({ fetch: globalThis.fetch, force: false })
    await expect(provider.apply(plan, globalThis.fetch)).rejects.toMatchObject({
      code: "CHANNEL_GMAIL_REQUEST_FAILED",
      status: 409,
    })
  })
})
