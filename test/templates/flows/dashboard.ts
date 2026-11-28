import { createServer } from "node:http"
import { expect } from "vitest"

import type { Flow, TemplateApp } from "../flows.ts"
import { selectedMode } from "../templates.ts"

const dev = selectedMode === "dev"
const run = Date.now().toString(36)

const webhookPort = 29651
const received: { body: string, signature: string | null }[] = []
if (dev) {
  process.env.FEEDBACK_WEBHOOK_URL = `http://127.0.0.1:${webhookPort}/feedback`
  process.env.FEEDBACK_WEBHOOK_SECRET = "template-smoke-test-secret"
}

let receiving: Promise<void> | undefined
function receiveWebhooks() {
  receiving ??= new Promise((resolve, reject) => {
    const receiver = createServer((request, response) => {
      let body = ""
      request.on("data", (chunk) => { body += String(chunk) })
      request.on("end", () => {
        received.push({ body, signature: request.headers["x-hub-signature-256"] as string ?? null })
        response.end("ok")
      })
    })
    receiver.once("error", reject)
    receiver.listen(webhookPort, "127.0.0.1", () => {
      receiver.unref()
      resolve()
    })
  })
  return receiving
}

const sessions = new Map<string, Promise<string>>()

function signIn(app: TemplateApp, name = "member") {
  const key = `${app.origin} ${name}`
  if (!sessions.has(key)) {
    sessions.set(key, (async () => {
      const response = await app.fetch("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: app.origin },
        body: JSON.stringify({ name: `Smoke ${name}`, email: `${name}-${run}@example.com`, password: "correct horse battery" }),
      })
      expect(response.status, await response.clone().text()).toBe(200)
      return response.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ")
    })())
  }
  return sessions.get(key)!
}

async function json<T = Record<string, unknown>>(response: Response, status = 200): Promise<T> {
  const text = await response.text()
  expect(response.status, `${response.url}: ${text.slice(0, 1000)}`).toBe(status)
  return JSON.parse(text) as T
}

async function member(app: TemplateApp, path: string, init: RequestInit = {}, name?: string) {
  const headers = new Headers(init.headers)
  headers.set("cookie", await signIn(app, name))
  headers.set("origin", app.origin)
  if (typeof init.body === "string") headers.set("content-type", "application/json")
  return app.fetch(path, { ...init, headers })
}

function sendFeedback(app: TemplateApp, body: Record<string, string>) {
  return app.fetch("/_vitehub/forms/feedback", {
    method: "POST",
    headers: { "content-type": "application/json", origin: app.origin },
    body: JSON.stringify(body),
  })
}

const feedbackSent = new Map<string, Promise<{ id: string, email: string }>>()
function feedback(app: TemplateApp) {
  if (!feedbackSent.has(app.origin)) {
    feedbackSent.set(app.origin, (async () => {
      if (dev) await receiveWebhooks()
      const email = `ana-${run}@acme.test`
      const { id } = await json<{ id: string }>(await sendFeedback(app, { name: "Ana", email, topic: "bug", message: "The export button does nothing on Safari." }), 201)
      return { id, email }
    })())
  }
  return feedbackSent.get(app.origin)!
}

async function setup(app: TemplateApp) {
  return json<{
    keys: { name: string, secret: boolean, status: string }[]
    observability: { configured: boolean, accepted: number, failed: number }
    deliveries: { id: string, event: string, state: string, createdAt: number }[]
  }>(await member(app, "/api/dashboard/setup"))
}

async function until<T>(read: () => Promise<T | undefined>, what: string, timeout = 30_000): Promise<T> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await read()
    if (value !== undefined) return value
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`${what} did not happen in ${timeout / 1000} seconds.`)
}

export const dashboard: Record<string, Flow> = {
  async auth(app) {
    const page = await app.fetch("/dashboard", { redirect: "manual" })
    expect(page.status).toBe(302)
    expect(page.headers.get("location")).toMatch(/^\/login/)
    expect((await app.fetch("/api/dashboard/me")).status).toBe(401)
    const me = await json(await member(app, "/api/dashboard/me"))
    expect(me.email).toBe(`member-${run}@example.com`)
    expect((await member(app, "/dashboard")).status).toBe(200)
  },

  async database(app) {
    const { email } = await feedback(app)
    const customers = await json<{ email: string, feedback: number }[]>(await member(app, "/api/dashboard/customers"))
    expect(customers.find(customer => customer.email === email)).toMatchObject({ feedback: 1 })
  },

  async kv(app) {
    expect(await json(await member(app, "/api/dashboard/preferences"))).toEqual({ inboxStatus: "open", density: "comfortable" })
    await json(await member(app, "/api/dashboard/preferences", { method: "PUT", body: JSON.stringify({ inboxStatus: "planned", density: "compact" }) }))
    expect(await json(await member(app, "/api/dashboard/preferences"))).toEqual({ inboxStatus: "planned", density: "compact" })
  },

  async cache(app) {
    await feedback(app)
    const before = await json<{ customers: number }>(await app.fetch("/api/stats"))
    expect(await json(await app.fetch("/api/stats"))).toEqual(before)
    await json(await sendFeedback(app, { name: "Ben", email: `ben-${run}@globex.test`, topic: "idea", message: "Let us pick a color for each board." }), 201)
    expect((await json<{ customers: number }>(await app.fetch("/api/stats"))).customers).toBe(before.customers + 1)
  },

  async env(app) {
    const { keys } = await setup(app)
    expect(keys.map(key => key.name)).toEqual(expect.arrayContaining(["FEEDBACK_WEBHOOK_URL", "FEEDBACK_WEBHOOK_SECRET", "POSTHOG_API_KEY", "TYPESAFE_API_KEY"]))
    expect(keys.find(key => key.name === "POSTHOG_API_KEY")).toMatchObject({ secret: true, status: "missing" })
    expect((await app.fetch("/api/dashboard/setup")).status).toBe(401)
  },

  async blob(app) {
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), char => char.charCodeAt(0))
    const form = new FormData()
    form.set("avatar", new File([png], "avatar.png", { type: "image/png" }))
    const { image } = await json<{ image: string }>(await member(app, "/api/dashboard/avatar", { method: "POST", body: form }))
    const avatar = await app.fetch(image)
    expect(avatar.status).toBe(200)
    expect(avatar.headers.get("content-type")).toBe("image/png")
    expect(new Uint8Array(await avatar.arrayBuffer())).toEqual(png)
    expect((await json(await member(app, "/api/dashboard/me"))).image).toBe(image)
  },

  async "rate-limit"(app) {
    const statuses: number[] = []
    while (statuses.length < 21 && statuses.at(-1) !== 429) {
      statuses.push((await member(app, "/api/dashboard/assistant", { method: "POST", body: "{}" }, "limited")).status)
    }
    expect(statuses.at(-1)).toBe(429)
    expect(statuses.slice(0, -1).every(status => status === 400)).toBe(true)
    expect(statuses.length).toBeGreaterThanOrEqual(11)
  },

  async agent(app) {
    const response = await member(app, "/api/dashboard/assistant", { method: "POST", body: JSON.stringify({ prompt: "How much feedback is open?" }) })
    if (!dev) {
      expect((await json(response, 502)).message).toContain("Open Setup to check the AI keys.")
      return
    }
    const answer = await json(response)
    expect(answer.text).toContain("feedback_stats")
  },

  async mcp(app) {
    const response = await app.fetch("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })
    expect(response.status).toBe(401)
    const metadata = response.headers.get("www-authenticate")?.match(/resource_metadata="([^"]+)"/)?.[1]
    expect(metadata).toBeTruthy()
    const resource = await json(await app.fetch(new URL(metadata!).pathname))
    expect(resource.resource).toBe(`${app.origin}/mcp`)
  },

  async sync(app) {
    const { id } = await feedback(app)
    expect((await app.fetch("/_vitehub/sync/feedback")).status).toBeGreaterThanOrEqual(401)
    const pull = await json<{ account: string, cursor: number, rows: { id: string, status: string }[] }>(await member(app, "/_vitehub/sync/feedback"))
    expect(pull.rows.find(row => row.id === id)).toMatchObject({ status: "open" })
    const push = await json<{ results: { status: string }[] }>(await member(app, "/_vitehub/sync/feedback", {
      method: "POST",
      body: JSON.stringify({ account: pull.account, cursor: pull.cursor, mutations: [{ id: `smoke-${run}`, op: "update", key: id, patch: { status: "planned" } }] }),
    }))
    expect(push.results).toMatchObject([{ status: "applied" }])
    const after = await json<{ rows: { id: string, status: string }[] }>(await member(app, "/_vitehub/sync/feedback"))
    expect(after.rows.find(row => row.id === id)).toMatchObject({ status: "planned" })
  },

  async device(app) {
    const response = await member(app, "/api/dashboard/assistant/last")
    if (!dev) {
      expect(response.status).toBe(204)
      return
    }
    expect(await json(response)).toMatchObject({ prompt: "How much feedback is open?" })
  },

  async choices(app) {
    const response = await member(app, "/api/dashboard/filters", { method: "POST", body: JSON.stringify({ text: "open bugs" }) })
    if (!dev) {
      expect((await json(response, 422)).message).toContain("TYPESAFE_API_KEY")
      return
    }
    expect(await json(response)).toMatchObject({ status: { include: ["open"], exclude: [] }, topic: { include: ["bug"], exclude: [] } })
  },

  async i18n(app) {
    expect(await (await app.fetch("/")).text()).toContain("Tell us what to build next.")
    for (const headers of [{ "accept-language": "es" }, { cookie: "locale=es" }]) {
      expect(await (await app.fetch("/", { headers })).text()).toContain("Cuéntanos qué construir después.")
    }
  },

  async forms(app) {
    await feedback(app)
    expect((await sendFeedback(app, { name: "Bot", email: "bot@spam.test", message: "Buy followers now, cheap!", website: "https://spam.test" })).status).toBe(202)
    const invalid = await json<{ issues: unknown[] }>(await sendFeedback(app, { name: "", email: "not an email", message: "short" }), 400)
    expect(invalid.issues.length).toBeGreaterThan(0)
  },

  async webhooks(app) {
    const startedAt = Date.now()
    const { id } = await feedback(app)
    if (!dev) {
      const { deliveries, keys } = await setup(app)
      expect(keys.find(key => key.name === "FEEDBACK_WEBHOOK_URL")).toMatchObject({ status: "missing" })
      expect(deliveries.filter(delivery => delivery.createdAt >= startedAt)).toEqual([])
      return
    }
    const delivery = await until(async () => received.find(item => item.body.includes(id)), "The feedback webhook delivery")
    expect(delivery.signature).toMatch(/^sha256=[0-9a-f]{64}$/)
    await until(async () => (await setup(app)).deliveries.find(item => item.state === "sent") ? true : undefined, "The sent delivery on the Setup page")
  },

  async content(app) {
    const help = await json(await app.fetch("/api/help/triage"))
    expect(JSON.stringify(help)).toContain("riage")
    const page = await app.fetch("/help/triage")
    expect(page.status).toBe(200)
  },

  async cms(app) {
    const id = `smoke-${run}`
    const draft = { title: "Smoke post", description: "Written by the smoke test.", date: "2026-11-28", body: "The team shipped dark mode." }
    await json(await member(app, `/api/dashboard/posts/${id}`, { method: "PUT", body: JSON.stringify(draft) }))
    expect((await json<{ id: string }[]>(await app.fetch("/api/blog"))).some(post => post.id === id)).toBe(false)
    await json(await member(app, `/api/dashboard/posts/${id}`, { method: "PUT", body: JSON.stringify({ ...draft, publish: true }) }))
    const posts = await json<{ id: string, title: string }[]>(await app.fetch("/api/blog"))
    expect(posts.find(post => post.id === id)).toMatchObject({ title: "Smoke post" })
    expect((await json(await app.fetch(`/api/blog/${id}`))).html).toContain("shipped dark mode")
    expect(await (await app.fetch(`/blog/${id}`)).text()).toContain("Smoke post")
  },

  async comments(app) {
    const page = `/blog/smoke-${run}`
    const headers = { "content-type": "application/json", origin: app.origin, "x-vitehub-comments-guest-id": `guest-${run}`, "x-vitehub-comments-guest-name": "Reader" }
    const created = await app.fetch("/_vitehub/comments/threads", { method: "POST", headers, body: JSON.stringify({ page, anchor: { kind: "page" }, body: "Dark mode looks great." }) })
    expect(created.status, await created.clone().text()).toBeLessThan(300)
    const list = await json<{ data: { messages?: { body: string }[] }[] }>(await app.fetch(`/_vitehub/comments/threads?page=${encodeURIComponent(page)}`, { headers }))
    expect(JSON.stringify(list.data)).toContain("Dark mode looks great.")
  },

  async observability(app) {
    const { observability, keys } = await setup(app)
    expect(observability.configured).toBe(false)
    expect(keys.find(key => key.name === "POSTHOG_API_KEY")).toMatchObject({ status: "missing" })
  },
}
