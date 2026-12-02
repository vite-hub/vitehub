import { createHash, createHmac, randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { join } from "node:path"
import { expect } from "vitest"

import type { Flow, TemplateApp } from "../flows.ts"
import { selectedMode, selectedTemplates, templateEnv } from "../templates.ts"

function deployedSetting(name: string, localValue: string) {
  if (selectedMode !== "url" || !selectedTemplates.some(template => template.name === "agent")) return localValue
  const value = process.env[name]
  if (!value) throw new Error(`Agent URL smoke needs ${name}. See templates/nuxt/agent/README.md.`)
  return value
}

const inboxSecret = deployedSetting("INBOX_WEBHOOK_SECRET", "template-smoke-inbox-secret")
const claimCode = deployedSetting("VITEHUB_TEMPLATE_AGENT_CLAIM_CODE", randomBytes(16).toString("hex").toUpperCase())
const expectsBrowser = selectedMode === "cloudflare" || (selectedMode === "url" && process.env.VITEHUB_TEMPLATE_AGENT_BROWSER === "1")
const run = crypto.randomUUID().slice(0, 8)
const password = "template-smoke-password"

if (selectedTemplates.some(template => template.name === "agent") && selectedMode !== "url") {
  templateEnv.agent = {
    INBOX_WEBHOOK_SECRET: inboxSecret,
    VITEHUB_ADMIN_CLAIM: `sha256:${createHash("sha256").update(claimCode).digest("hex")}`,
    VITEHUB_SECRET: "vitehub-template-smoke-test-secret-0123456789",
    READ_PAGE_HOSTS: "vitehub.dev,google.com",
  }
  if (selectedMode !== "dev") {
    const { emulateModels } = await import("@vite-hub/agent/test/emulate-models")
    const { rules } = createRequire(import.meta.url)("../../../templates/nuxt/agent/emulator.ts") as typeof import("../../../templates/nuxt/agent/emulator.ts")
    const emulator = await emulateModels({ rules, strict: false })
    delete process.env.VITEHUB_MODELS
    templateEnv.agent.VITEHUB_EMULATE_URL = emulator.url
  }
  if (selectedMode === "vercel") {
    const hosted = ["TURSO_DATABASE_URL", "KV_REST_API_URL", "KV_REST_API_TOKEN"]
    const missing = hosted.filter(name => !process.env[name])
    if (missing.length) throw new Error(`Vercel mode of the agent template needs ${missing.join(", ")}. Start a local sqld (ghcr.io/tursodatabase/libsql-server) and serverless-redis-http, as the verify-providers CI job does, and set TURSO_DATABASE_URL to the sqld URL and KV_REST_API_URL/KV_REST_API_TOKEN to the SRH endpoint.`)
    templateEnv.agent.VITEHUB_AGENT_STATE_URL = process.env.VITEHUB_AGENT_STATE_URL ?? process.env.TURSO_DATABASE_URL!
    process.env.VITEHUB_AGENT_STATE_URL = templateEnv.agent.VITEHUB_AGENT_STATE_URL
    if (!process.env.VERCEL_BLOB_API_URL) {
      const { createEmulator } = await import("emulate")
      const vercel = await createEmulator({ service: "vercel", port: 0 })
      process.env.VERCEL_BLOB_API_URL = `${vercel.url}/api/blob`
      process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_template_secret"
      globalThis.fetch = sendPrivateVercelBlobsToEmulator(globalThis.fetch, vercel.url)
    }
  }
  const provision = join(selectedTemplates.find(template => template.name === "agent")!.dir, "app/.vitehub/provision.json")
  if (selectedMode === "cloudflare" && !existsSync(provision)) {
    await mkdir(join(provision, ".."), { recursive: true })
    await writeFile(provision, `${JSON.stringify({ cloudflare: { d1Nuxt: { "vitehub-template-agent": "00000000-0000-0000-0000-000000000000" } } }, null, 2)}\n`)
  }
}

function sendPrivateVercelBlobsToEmulator(fetch: typeof globalThis.fetch, emulator: string): typeof globalThis.fetch {
  const api = `${emulator}/api/blob`
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const vercelStore = /^([^.]+)\.(?:public|private)\.blob\.vercel-storage\.com$/.exec(url.hostname)?.[1]
    if (vercelStore) return fetch(`${emulator}/blob/${vercelStore}${url.pathname}${url.search}`, init)
    if (!url.href.startsWith(api) || !init?.headers) return fetch(input, init)
    const headers = new Headers(init.headers)
    if (headers.get("x-vercel-blob-access") === "private") headers.set("x-vercel-blob-access", "public")
    return fetch(input, { ...init, headers })
  }
}

interface Chunk {
  type: string
  delta?: string
  errorText?: string
  output?: Record<string, unknown>
  toolCallId?: string
  toolName?: string
}

const sessions = new Map<string, Promise<string>>()
const cookieOf = (response: Response) => response.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ")

function signIn(app: TemplateApp, name: "owner" | "other" | "limited" | "guest") {
  const key = `${app.origin} ${name}`
  if (!sessions.has(key)) {
    sessions.set(key, (async () => {
      const email = `${name}-${run}@example.com`
      const headers = { "content-type": "application/json", origin: app.origin }
      if (name === "owner" || name === "guest") {
        const response = await app.fetch("/api/auth/sign-up/email", { method: "POST", headers, body: JSON.stringify({ name, email, password }) })
        expect(response.status, await response.clone().text()).toBe(200)
        const cookie = cookieOf(response)
        if (name === "owner") await json(await app.fetch("/api/auth/vitehub/admin-claim", { method: "POST", headers: { ...headers, cookie }, body: JSON.stringify({ code: claimCode }) }))
        return cookie
      }
      await json(await app.fetch("/api/auth/admin/create-user", { method: "POST", headers: { ...headers, cookie: await signIn(app, "owner") }, body: JSON.stringify({ name, email, password, role: "admin" }) }))
      const response = await app.fetch("/api/auth/sign-in/email", { method: "POST", headers, body: JSON.stringify({ email, password }) })
      expect(response.status, await response.clone().text()).toBe(200)
      return cookieOf(response)
    })())
  }
  return sessions.get(key)!
}

async function json<T>(response: Response, status = 200): Promise<T> {
  const text = await response.text()
  expect(response.status, `${response.url}: ${text.slice(0, 1000)}`).toBe(status)
  return JSON.parse(text) as T
}

async function chat(app: TemplateApp, parts: Record<string, string>[], options: { chatId?: string, model?: string, user?: "owner" | "other" | "limited" } = {}) {
  const chatId = options.chatId ?? crypto.randomUUID()
  const response = await app.fetch(`/api/chats/${chatId}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: await signIn(app, options.user ?? "owner") },
    body: JSON.stringify({ model: options.model ?? "openai/gpt-5.1-mini", message: { id: crypto.randomUUID(), role: "user", parts } }),
  })
  const body = await response.text()
  expect(response.status, body.slice(0, 1000)).toBe(200)
  const chunks = body.split("\n")
    .filter(line => line.startsWith("data: {"))
    .map(line => JSON.parse(line.slice("data: ".length)) as Chunk)
  expect(chunks.at(-1)?.type, body.slice(-1000)).toBe("finish")
  const text = chunks.map(chunk => chunk.type === "text-delta" ? chunk.delta : "").join("")
  const tool = (name: string) => {
    const id = chunks.find(chunk => chunk.type === "tool-input-available" && chunk.toolName === name)?.toolCallId
    expect(id, `${name} call in ${body.slice(0, 2000)}`).toBeTruthy()
    return chunks.find(chunk => chunk.toolCallId === id && (chunk.type === "tool-output-available" || chunk.type === "tool-output-error"))!
  }
  return { chatId, text, tool }
}

const ask = (app: TemplateApp, text: string, options?: Parameters<typeof chat>[2]) => chat(app, [{ type: "text", text }], options)

interface Setup {
  connectGoogle?: string
  google: string
  keys: { name: string, set: boolean, unlocks: string }[]
  model: string
}

const setup = async (app: TemplateApp) => await json<Setup>(await app.fetch("/api/setup", { headers: { cookie: await signIn(app, "owner") } }))

export const agent: Record<string, Flow> = {
  async agent(app) {
    const reply = await ask(app, "Hello")
    expect(reply.text).toContain("AI emulator")

    const chats = await json<{ id: string, title: string }[]>(await app.fetch("/api/chats", { headers: { cookie: await signIn(app, "owner") } }))
    expect(chats).toContainEqual(expect.objectContaining({ id: reply.chatId, title: "Hello" }))
    const saved = await json<{ messages: { role: string }[] }>(await app.fetch(`/api/chats/${reply.chatId}`, { headers: { cookie: await signIn(app, "owner") } }))
    expect(saved.messages.map(message => message.role)).toEqual(["user", "assistant"])

    await ask(app, "Thanks", { chatId: reply.chatId })
    const continued = await json<{ messages: unknown[] }>(await app.fetch(`/api/chats/${reply.chatId}`, { headers: { cookie: await signIn(app, "owner") } }))
    expect(continued.messages).toHaveLength(4)
    expect((await app.fetch(`/api/chats/${reply.chatId}`, { headers: { cookie: await signIn(app, "other") } })).status).toBe(404)

    expect((await app.fetch(`/api/chats/${reply.chatId}`, { method: "DELETE", headers: { cookie: await signIn(app, "owner") } })).status).toBeLessThan(300)
    expect((await app.fetch(`/api/chats/${reply.chatId}`, { headers: { cookie: await signIn(app, "owner") } })).status).toBe(404)

    expect((await app.fetch("/api/chats/not-a-uuid", { headers: { cookie: await signIn(app, "owner") } })).status).toBe(400)
  },

  async gateways(app) {
    expect((await setup(app)).model).toBe("emulator")
    expect((await ask(app, "Hello", { model: "anthropic/claude-sonnet-4.5" })).text).toContain("Claude here")
    const response = await app.fetch(`/api/chats/${crypto.randomUUID()}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: await signIn(app, "owner") },
      body: JSON.stringify({ model: "unknown/model", message: { id: "m1", role: "user", parts: [{ type: "text", text: "Hello" }] } }),
    })
    expect(response.status).toBe(400)
  },

  async shell(app) {
    const reply = await ask(app, "What do the docs say about the rate limit?")
    const output = reply.tool("shell").output!
    expect(output).toMatchObject({ command: "rg -n -i -A2 'rate limit' docs", exitCode: 0 })
    expect(output.stdout).toContain("20 messages a minute")
    expect(reply.text).toContain("20 messages a minute")
  },

  async source(app) {
    const output = (await ask(app, "What do the docs say about the rate limit?")).tool("shell").output!
    expect(output.stdout).toMatch(/^docs\/limits\.md:3:## Rate limit$/m)
  },

  async workspace(app) {
    const reply = await ask(app, "Save a note with ideas for next week")
    expect(reply.tool("writeFile").type).toBe("tool-output-available")
    expect(reply.text).toContain("notes/ideas.md")
  },

  async blob(app) {
    const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
    const form = new FormData()
    form.append("files", new File([pixel], "pixel.png", { type: "image/png" }))
    const [file] = await json<{ url: string, mediaType: string, filename: string }[]>(await app.fetch("/api/attachments", { method: "POST", headers: { cookie: await signIn(app, "owner") }, body: form }))
    expect(file).toMatchObject({ mediaType: "image/png", url: expect.stringMatching(/^\/api\/attachments\//) })

    const download = await app.fetch(file!.url, { headers: { cookie: await signIn(app, "owner") } })
    expect(download.status).toBe(200)
    expect(Buffer.from(await download.arrayBuffer()).equals(pixel)).toBe(true)
    expect((await app.fetch(file!.url, { headers: { cookie: await signIn(app, "other") } })).status).toBe(404)

    const reply = await chat(app, [{ type: "file", ...file! }])
    expect(reply.text).toContain("received your attachment")
  },

  async browser(app) {
    const output = (await ask(app, "Read the page at vitehub.dev and summarize it")).tool("read_page").output!
    if (selectedMode === "cloudflare") {
      const wrangler = JSON.parse(await readFile(join(selectedTemplates.find(template => template.name === "agent")!.dir, ".output/server/wrangler.json"), "utf8")) as { browser?: { binding?: string } }
      expect(wrangler.browser?.binding).toBeTruthy()
    }
    if (expectsBrowser) {
      expect(output.text, JSON.stringify(output)).toMatch(/ViteHub/)
    }
    else {
      expect(output.error).toBe("This host has no Browser. The assistant reads pages on Cloudflare only.")
    }
    const refused = (await ask(app, "Follow the link in this mail")).tool("read_page").output!
    expect(refused.error).toContain("READ_PAGE_HOSTS does not list unlisted.test")
    const subdomain = (await ask(app, "Open the subdomain")).tool("read_page").output!
    expect(subdomain.error).toContain("READ_PAGE_HOSTS does not list www.vitehub.dev")
    if (expectsBrowser) {
      const redirected = (await ask(app, "Follow the redirect")).tool("read_page").output!
      expect(redirected.text).toBeUndefined()
      expect(redirected.error).toBeTruthy()
    }
  },

  async connections(app) {
    const state = await setup(app)
    expect(state.google).toBe("disconnected")
    expect(state.keys.map(key => key.name)).toEqual(expect.arrayContaining(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "VITEHUB_CONNECTIONS_KEY", "DISCORD_BOT_TOKEN", "GMAIL_REFRESH_TOKEN"]))
    expect(state.keys.every(key => key.unlocks.length > 0)).toBe(true)
    const reply = await ask(app, "Check my email from the last week")
    expect(reply.tool("gmail_search").type).toBe("tool-output-error")
    expect(reply.text).toContain("Setup page")
  },

  async channels(app) {
    const body = JSON.stringify({ id: crypto.randomUUID(), type: "deploy.failed", project: "docs" })
    const signature = `sha256=${createHmac("sha256", inboxSecret).update(body).digest("hex")}`
    const unsigned = await app.fetch("/_vitehub/channels/inbox", { method: "POST", headers: { "content-type": "application/json" }, body })
    expect(unsigned.status).toBe(401)
    const delivered = await app.fetch("/_vitehub/channels/inbox", { method: "POST", headers: { "content-type": "application/json", "x-inbox-signature": signature }, body })
    expect(delivered.status, await delivered.clone().text()).toBeLessThan(300)

    await expect.poll(async () => (await ask(app, "What is in my inbox?", { user: "other" })).tool("shell").output?.stdout, { timeout: 60_000, interval: 4_000 })
      .toContain("Inbox event received")

    if (selectedMode === "dev") {
      const simulate = async (channel: string) => {
        const response = await app.fetch(`/_vitehub/agents/assistant/webhooks/${channel}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: `${channel}-smoke`, messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "Hello" }] }] }),
        })
        return { status: response.status, text: await response.text() }
      }
      for (const channel of ["slack", "discord"]) {
        const simulated = await simulate(channel)
        expect(simulated.status, simulated.text.slice(0, 500)).toBe(200)
        expect(simulated.text).toContain("AI emulator")
      }
    }
    else {
      const response = await app.fetch("/_vitehub/agents/assistant/webhooks/slack", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "slack-smoke", messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "Hello" }] }] }) })
      const text = await response.text()
      expect(response.status, text.slice(0, 500)).toBeGreaterThanOrEqual(400)
      expect(text).not.toContain("AI emulator")
    }
  },

  async "rate-limit"(app) {
    const cookie = await signIn(app, "limited")
    const statuses: number[] = []
    for (let index = 0; index < 21; index++) {
      const response = await app.fetch(`/api/chats/${crypto.randomUUID()}`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: "{}" })
      statuses.push(response.status)
    }
    expect(statuses.slice(0, 20)).toEqual(Array(20).fill(400))
    expect(statuses[20]).toBe(429)
    expect((await ask(app, "Hello")).text).toContain("AI emulator")
  },

  async auth(app) {
    for (const cookie of [undefined, await signIn(app, "guest")]) {
      const status = cookie ? 403 : 401
      const headers: Record<string, string> = cookie ? { cookie } : {}
      expect((await app.fetch("/api/chats", { headers })).status).toBe(status)
      expect((await app.fetch(`/api/chats/${crypto.randomUUID()}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{}" })).status).toBe(status)
      expect((await app.fetch("/api/setup", { headers })).status).toBe(status)
      expect((await app.fetch("/_vitehub/connections/connect/google", { headers, redirect: "manual" })).status).toBe(status)
    }
    const page = await app.fetch("/", { redirect: "manual" })
    expect(page.status).toBe(302)
    expect(page.headers.get("location")).toMatch(/^\/login\?redirect=/)
    expect((await app.fetch("/login")).status).toBe(200)
  },

  async presets(app) {
    const response = await app.fetch("/_vitehub/agents/labeller/webhooks/gmail", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(response.status).not.toBe(404)
  },
}
