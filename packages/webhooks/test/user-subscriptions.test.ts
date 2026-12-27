import { createHmac } from "node:crypto"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { verifyWebhook } from "@vite-hub/env"
import { createOperationRegistry, failureStatus } from "@vite-hub/internal/operations"
import { hubEventListener } from "@vite-hub/runtime/internal/hub-events"

import { createDrizzleWebhookEndpointStore, createDrizzleWebhookStore, webhooksTables } from "../src/database.ts"
import { configureUserSubscriptions, createMemberEndpoint, getMemberEndpoint, sendMemberEvent } from "../src/index.ts"
import { webhooksOperations } from "../src/operations.ts"
import { deliverWebhookWake, installWebhooks } from "../src/runtime.ts"

import type { Result } from "@vite-hub/internal/operations"
import type { Client } from "@libsql/client"
import type { HubPackageEvent } from "@vite-hub/runtime/internal/hub-events"
import type { OperationApp, OperationCaller } from "@vite-hub/internal/operations"
import type { UserSubscriptionAccess } from "../src/index.ts"
import type { WebhookWake } from "../src/runtime.ts"

const host = "203.0.113.10"
const url = `https://${host}/hooks/private-path?token=private-token`
const registry = createOperationRegistry([{ operations: webhooksOperations }])
const access = { mode: "token", sections: ["webhooks:personal"] }
const callers = new WeakMap<OperationApp, OperationCaller>()

function actor(caller: OperationCaller, app: OperationApp): OperationApp {
  callers.set(app, caller)
  return app
}

const ana: OperationApp = actor("mcp", { access, user: { id: "user_ana", name: "Ana" } })
const tom: OperationApp = actor("mcp", { access, user: { id: "user_tom", name: "Tom" } })
const anaReadOnly: OperationApp = actor("mcp", { access: { mode: "token", sections: ["webhooks:personal:read"] }, user: { id: "user_ana", name: "Ana" } })
const anaInConsole: OperationApp = actor("http", { access: { ...access, via: "console" }, request: new Request("https://app.example.com/_vitehub/rpc"), user: { id: "console_ana", email: "ana@example.com", emailVerified: true } })
const cli: OperationApp = actor("cli", { access: { ...access, via: "cli" }, user: null })

interface Sub { id: string, state: string, host: string }

let client: Client
let wakes: WebhookWake[] = []
let posts: Array<{ url: string, headers: Headers, body: string }> = []
let receiver: "proof" | "no-proof" | "bad-proof" | "error"
let statuses: number[] = []
let secret = ""
let checks: UserSubscriptionAccess[] = []
let allowed: (access: UserSubscriptionAccess) => boolean | Promise<boolean>
let hold: Promise<void> | undefined
let clock = 1_700_000_000_000
const outputs: unknown[] = []

function withStatus(result: Result): Result {
  return result.ok ? result : { ...result, failure: { ...result.failure, status: result.failure.status ?? failureStatus(result.failure.code) } }
}

async function call(context: OperationApp, name: string, input: unknown = {}): Promise<Result> {
  return withStatus(await registry.call(name, input, { app: context, caller: callers.get(context) ?? "http" }))
}

async function value<T = unknown>(context: OperationApp, name: string, input: unknown = {}): Promise<T> {
  const result = await call(context, name, input)
  if (!result.ok) throw new Error(`${name} failed: ${JSON.stringify(result)}`)
  if (name !== "webhooks.subscription-create" && name !== "webhooks.subscription-update") outputs.push(result.output)
  return result.output as T
}

async function create(context = ana, events = ["comments.comment"], scope: unknown = { subject: { kind: "page", id: "/guide" } }) {
  const created = await value<{ subscription: Sub, secret: string }>(context, "webhooks.subscription-create", { name: "Guide comments", url, events, scope })
  secret = created.secret
  return created.subscription
}

async function activate(context = ana) {
  const subscription = await create(context)
  await value(context, "webhooks.subscription-test", { id: subscription.id })
  const active = await value<Sub>(context, "webhooks.subscription-activate", { id: subscription.id })
  vi.setSystemTime(Date.now() + 1)
  return active
}

function comment(page: string, id = "evt_1"): HubPackageEvent {
  return { id, name: "comments.comment", data: { thread: { id: "thr_1", page }, message: { id: "msg_1", body: "launch plan text" } }, emittedAt: Date.now(), attempt: 1, listener: "@webhooks" }
}

async function emit(input: HubPackageEvent) {
  const listener = hubEventListener("@webhooks")
  if (!listener) throw new Error("@webhooks is not registered")
  await listener.handler(input)
}

async function flush() {
  for (const wake of wakes.splice(0)) await deliverWebhookWake(wake).catch(() => undefined)
}

async function verified(post: { url: string, headers: Headers, body: string }) {
  process.env.CHECK_SECRET = secret
  try {
    const [error] = await verifyWebhook(new Request(post.url, { method: "POST", headers: post.headers, body: post.body }), { provider: "github", secret: "CHECK_SECRET" })
    return error === undefined
  }
  finally {
    delete process.env.CHECK_SECRET
  }
}

beforeEach(async () => {
  wakes = []
  posts = []
  statuses = []
  hold = undefined
  checks = []
  receiver = "proof"
  allowed = () => true
  clock += 60_000
  vi.useFakeTimers({ toFake: ["Date"], now: clock })
  process.env.VITEHUB_WEBHOOKS_KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${webhooksTables.join(";\n")};`)
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
    const request = new Request(input, init)
    const body = await request.text()
    posts.push({ url: request.url, headers: request.headers, body })
    const verification = request.headers.get("x-vitehub-event") === "webhooks.verification"
    if (!verification) return new Response("ok", { status: statuses.shift() ?? 202 })
    await hold
    if (receiver === "error") return new Response("no", { status: 500 })
    if (receiver === "no-proof") return new Response("ok", { status: 200 })
    const challenge = (JSON.parse(body) as { challenge: string }).challenge
    const proof = createHmac("sha256", receiver === "bad-proof" ? "other" : secret).update(challenge).digest("hex")
    return new Response("ok", { status: 200, headers: { "x-vitehub-proof": proof } })
  })
  const db = drizzle({ client })
  installWebhooks({
    webhooks: {},
    store: createDrizzleWebhookStore(db),
    endpoints: createDrizzleWebhookEndpointStore(db),
    wake: async (wake) => {
      wakes.push(wake)
      return [undefined, undefined] as const
    },
    resolveVerifiedOwner: async email => email === "ana@example.com" ? "user_ana" : undefined,
  })
  configureUserSubscriptions({
    events: ["comments.comment"],
    trustedHosts: [host],
    maxPerUser: 2,
    subject: (event) => {
      const thread = (event.data as { thread?: { page?: string } }).thread
      return thread?.page ? { kind: "page", id: thread.page } : undefined
    },
    authorize: (request) => {
      checks.push(request)
      return allowed(request)
    },
  })
})

afterEach(() => {
  configureUserSubscriptions(undefined)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete process.env.VITEHUB_WEBHOOKS_KEY
  client.close()
  const text = JSON.stringify(outputs.splice(0))
  for (const leak of ["private-path", "private-token", "launch plan text", secret].filter(Boolean)) expect(text).not.toContain(leak)
})

describe("user subscriptions", () => {
  it("runs create, test, activate, pause, resume, edit, and delete as the owner", async () => {
    const subscription = await create()
    expect(subscription).toMatchObject({ state: "unverified", host })
    expect(secret).toMatch(/^whsec_|^[\w-]{20,}$/)

    const early = await call(ana, "webhooks.subscription-activate", { id: subscription.id })
    expect(early).toMatchObject({ failure: { code: "WEBHOOKS_SUBSCRIPTION_INVALID" }, ok: false })

    receiver = "bad-proof"
    expect(await value(ana, "webhooks.subscription-test", { id: subscription.id })).toMatchObject({ verified: false, subscription: { state: "unverified" } })
    vi.setSystemTime(Date.now() + 11_000)
    receiver = "proof"
    expect(await value(ana, "webhooks.subscription-test", { id: subscription.id })).toMatchObject({ verified: true, subscription: { state: "verified" } })
    expect(posts.at(-1)!.headers.get("x-vitehub-event")).toBe("webhooks.verification")
    expect(await value(ana, "webhooks.subscription-activate", { id: subscription.id })).toMatchObject({ state: "active" })
    expect(await value(ana, "webhooks.subscription-pause", { id: subscription.id })).toMatchObject({ state: "paused" })
    expect(await value(ana, "webhooks.subscription-resume", { id: subscription.id })).toMatchObject({ state: "active" })

    const renamed = await value<{ subscription: Sub }>(ana, "webhooks.subscription-update", { id: subscription.id, name: "Renamed" })
    expect(renamed.subscription).toMatchObject({ state: "active" })
    const moved = await value<{ subscription: Sub }>(ana, "webhooks.subscription-update", { id: subscription.id, url: `https://${host}/other` })
    expect(moved.subscription.state).toBe("unverified")
    const rotated = await value<{ secret?: string }>(ana, "webhooks.subscription-update", { id: subscription.id, rotateSecret: true })
    expect(rotated.secret).toBeTruthy()

    const listed = await value<{ options: { enabled: boolean, events: string[] }, subscriptions: Sub[] }>(ana, "webhooks.subscriptions")
    expect(listed.options).toMatchObject({ enabled: true, events: ["comments.comment"] })
    expect(listed.subscriptions).toHaveLength(1)
    await value(ana, "webhooks.subscription-delete", { id: subscription.id })
    expect((await value<{ subscriptions: Sub[] }>(ana, "webhooks.subscriptions")).subscriptions).toEqual([])
  })

  it("does not verify without a valid proof, and tests at most once in 10 seconds", async () => {
    const subscription = await create()
    for (const answer of ["no-proof", "error"] as const) {
      receiver = answer
      vi.setSystemTime(Date.now() + 11_000)
      expect(await value(ana, "webhooks.subscription-test", { id: subscription.id })).toMatchObject({ verified: false })
    }
    expect(await call(ana, "webhooks.subscription-test", { id: subscription.id })).toMatchObject({ failure: { code: "WEBHOOKS_SUBSCRIPTION_INVALID" }, ok: false })
    expect(await call(ana, "webhooks.subscription-activate", { id: subscription.id })).toMatchObject({ ok: false })
  })

  it("refuses a URL on a host that the app does not trust, an event it does not export, and a quota overflow", async () => {
    expect(await call(ana, "webhooks.subscription-create", { name: "x", url: "https://evil.example.com/hook", events: ["comments.comment"] })).toMatchObject({ failure: { status: 400, code: "WEBHOOKS_URL_REFUSED" }, ok: false })
    expect(await call(ana, "webhooks.subscription-create", { name: "x", url, events: ["workflow.failed"] })).toMatchObject({ failure: { code: "WEBHOOKS_SUBSCRIPTION_INVALID" }, ok: false })
    await create()
    await create()
    expect(await call(ana, "webhooks.subscription-create", { name: "third", url, events: ["comments.comment"] })).toMatchObject({ failure: { code: "WEBHOOKS_SUBSCRIPTION_INVALID" }, ok: false })
  })

  it("lets only the owner see or change a subscription, and refuses the CLI and a read-only grant", async () => {
    const subscription = await create()
    for (const name of ["webhooks.subscription-test", "webhooks.subscription-pause", "webhooks.subscription-delete", "webhooks.subscription-deliveries"]) {
      expect(await call(tom, name, { id: subscription.id })).toMatchObject({ failure: { status: 404, code: "WEBHOOKS_ENDPOINT_NOT_FOUND" }, ok: false })
    }
    expect((await value<{ subscriptions: Sub[] }>(tom, "webhooks.subscriptions")).subscriptions).toEqual([])
    expect(await call(cli, "webhooks.subscription-create", { name: "x", url, events: ["comments.comment"] })).toMatchObject({ failure: { code: "WEBHOOKS_SUBSCRIPTION_NO_OWNER" }, ok: false })
    expect((await value<{ subscriptions: Sub[] }>(cli, "webhooks.subscriptions")).subscriptions).toEqual([])
    expect(await call(anaReadOnly, "webhooks.subscription-create", { name: "x", url, events: ["comments.comment"] })).toMatchObject({ failure: { status: 403 }, ok: false })
    expect(await call(anaReadOnly, "webhooks.subscriptions")).toMatchObject({ ok: true })
    const own = await create(anaInConsole)
    const mine = await value<{ subscriptions: Sub[] }>(anaInConsole, "webhooks.subscriptions")
    expect(mine.subscriptions.map(row => row.id)).toEqual([own.id])
    expect((await value<{ subscriptions: Sub[] }>(ana, "webhooks.subscriptions")).subscriptions.map(row => row.id)).toEqual([subscription.id, own.id].sort())
  })

  it.each([ana, anaInConsole])("keeps personal grants separate from webhook administration over an app user and the Console", async (owner) => {
    const { id } = await activate(owner)
    statuses = [503]
    await emit(comment("/guide"))
    const [delivery] = await value<Array<{ id: string }>>(owner, "webhooks.subscription-deliveries", { id })
    const pending = { id: delivery!.id }
    for (const context of [owner, tom]) {
      for (const operation of ["list", "endpoints", "pending", "deliveries"]) {
        expect(await call(context, `webhooks.${operation}`)).toMatchObject({ failure: { status: 403 }, ok: false })
      }
      for (const operation of ["disable-endpoint", "enable-endpoint"]) {
        expect(await call(context, `webhooks.${operation}`, { id })).toMatchObject({ failure: { status: 403 }, ok: false })
      }
      for (const operation of ["cancel", "flush", "redeliver", "get"]) {
        expect(await call(context, `webhooks.${operation}`, pending)).toMatchObject({ failure: { status: 403 }, ok: false })
      }
    }
    const admin = { ...tom, access: { ...access, sections: ["webhooks"] } }
    await value(admin, "webhooks.disable-endpoint", { id })
    await value(admin, "webhooks.enable-endpoint", { id })
    await value(admin, "webhooks.cancel", pending)
    const replay = { ...pending, subscriptionId: id }
    expect(await call(tom, "webhooks.redeliver", replay)).toMatchObject({ failure: { status: 403 }, ok: false })
    expect(await call(owner, "webhooks.redeliver", { ...pending, subscriptionId: "whe_other" })).toMatchObject({ failure: { status: 404 }, ok: false })
    expect(await value(owner, "webhooks.redeliver", replay)).toMatchObject({ status: "sent" })
  })

  it("sends a signed comment only for the resource in scope, from a real event", async () => {
    const subscription = await activate()
    await emit(comment("/other", "evt_other"))
    await emit(comment("/guide", "evt_guide"))
    await flush()
    const sent = posts.filter(post => post.headers.get("x-vitehub-event") === "comments.comment")
    expect(sent).toHaveLength(1)
    expect(await verified(sent[0]!)).toBe(true)
    expect(JSON.parse(sent[0]!.body)).toMatchObject({ id: "evt_guide", event: "comments.comment", data: { thread: { page: "/guide" }, message: { id: "msg_1" } } })
    const history = await value<Array<{ state: string }>>(ana, "webhooks.subscription-deliveries", { id: subscription.id })
    expect(history).toHaveLength(1)
    expect(history[0]!.state).toBe("sent")
    expect(history[0]).toMatchObject({ body: null })
    expect(checks.some(check => check.phase === "send" && check.subject?.id === "/guide")).toBe(true)
  })

  it("does not fan out delayed events from before activation or a pause", async () => {
    const before = comment("/guide", "evt_before")
    const { id } = await activate()
    await emit(before)
    await value(ana, "webhooks.subscription-pause", { id })
    const paused = comment("/guide", "evt_paused")
    vi.setSystemTime(Date.now() + 1)
    await value(ana, "webhooks.subscription-resume", { id })
    await emit(paused)
    vi.setSystemTime(Date.now() + 1)
    await emit(comment("/guide", "evt_after"))
    await flush()
    expect(await value(ana, "webhooks.subscription-deliveries", { id })).toMatchObject([{ state: "sent", key: "evt_after" }])
  })

  it("never retries an event to a replacement URL after it has been verified and activated", async () => {
    const { id } = await activate()
    statuses = [503]
    await emit(comment("/guide"))
    expect(await value(ana, "webhooks.subscription-deliveries", { id })).toMatchObject([{ state: "pending" }])
    vi.setSystemTime(Date.now() + 10_000)
    await value(ana, "webhooks.subscription-update", { id, url: `https://${host}/replacement` })
    await value(ana, "webhooks.subscription-test", { id })
    await value(ana, "webhooks.subscription-activate", { id })
    vi.setSystemTime(Date.now() + 3_600_000)
    await flush()
    expect(await value(ana, "webhooks.subscription-deliveries", { id })).toMatchObject([{ state: "cancelled" }])
    expect(posts.filter(post => post.headers.get("x-vitehub-event") === "comments.comment").map(post => post.url)).toEqual([url])
  })

  it("rechecks the access before each post and cancels when it is gone, even on a retry", async () => {
    const subscription = await activate()
    statuses = [500, 500, 500, 500, 500, 500]
    await emit(comment("/guide"))
    await flush()
    const before = posts.filter(post => post.headers.get("x-vitehub-event") === "comments.comment").length
    expect(before).toBeGreaterThan(0)
    allowed = access => access.phase !== "retry" && access.phase !== "send"
    vi.setSystemTime(Date.now() + 3_600_000)
    await flush()
    expect(posts.filter(post => post.headers.get("x-vitehub-event") === "comments.comment")).toHaveLength(before)
    const history = await value<Array<{ state: string }>>(ana, "webhooks.subscription-deliveries", { id: subscription.id })
    expect(history.some(row => row.state === "cancelled" || row.state === "pending")).toBe(true)
  })

  it("cancels a retry when the destination changes during authorization", async () => {
    const subscription = await activate()
    statuses = [503]
    await emit(comment("/guide"))
    const attempts = () => posts.filter(post => post.headers.get("x-vitehub-event") === "comments.comment")
    expect(attempts()).toHaveLength(1)
    allowed = async (access) => {
      if (access.phase === "retry") await value(ana, "webhooks.subscription-update", { id: subscription.id, url: `https://${host}/new` })
      return true
    }
    vi.setSystemTime(Date.now() + 3_600_000)
    await flush()
    expect(checks.some(check => check.phase === "retry")).toBe(true)
    expect(attempts()).toHaveLength(1)
    expect(await value(ana, "webhooks.subscription-deliveries", { id: subscription.id })).toMatchObject([{ state: "cancelled" }])
  })

  it("stops events when the subscription pauses, is deleted, or the app no longer exports the event", async () => {
    const subscription = await activate()
    await value(ana, "webhooks.subscription-pause", { id: subscription.id })
    await emit(comment("/guide", "evt_paused"))
    await flush()
    expect(posts.filter(post => post.headers.get("x-vitehub-event") === "comments.comment")).toHaveLength(0)
    await value(ana, "webhooks.subscription-resume", { id: subscription.id })
    configureUserSubscriptions({ events: ["forms.submit"], trustedHosts: [host], authorize: () => true })
    await emit(comment("/guide", "evt_unexported"))
    await flush()
    expect(posts.filter(post => post.headers.get("x-vitehub-event") === "comments.comment")).toHaveLength(0)
  })

  it("never lists the URL or the secret again, and keeps off a subscription that an admin disabled", async () => {
    const subscription = await activate()
    const listed = JSON.stringify(await value(ana, "webhooks.subscriptions"))
    expect(listed).not.toContain("private-path")
    expect(listed).not.toContain(secret)
    await client.execute({ sql: "UPDATE vitehub_webhook_endpoints SET disabled_at = ?, disabled_by = ? WHERE id = ?", args: [Date.now(), "admin", subscription.id] })
    expect(await call(ana, "webhooks.subscription-resume", { id: subscription.id })).toMatchObject({ ok: false })
    expect(await call(ana, "webhooks.subscription-update", { id: subscription.id, name: "again" })).toMatchObject({ ok: false })
    await emit(comment("/guide", "evt_disabled"))
    await flush()
    expect(posts.filter(post => post.headers.get("x-vitehub-event") === "comments.comment")).toHaveLength(0)
  })

  it.each([undefined, { events: ["comments.comment"], trustedHosts: [], authorize: () => true }])("disables subscriptions without any trusted hosts (%j)", async (policy) => {
    configureUserSubscriptions(policy)
    expect(await call(ana, "webhooks.subscription-create", { name: "x", url, events: ["comments.comment"] })).toMatchObject({ failure: { code: "WEBHOOKS_SUBSCRIPTIONS_OFF" }, ok: false })
    expect(await value(ana, "webhooks.subscriptions")).toMatchObject({ options: { enabled: false }, subscriptions: [] })
  })

  it("keeps the quota when creates run at the same time", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => call(ana, "webhooks.subscription-create", { name: "x", url, events: ["comments.comment"] })))
    expect(results.filter(result => result.ok)).toHaveLength(2)
    expect(results.filter(result => !result.ok)).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ failure: expect.objectContaining({ code: "WEBHOOKS_SUBSCRIPTION_INVALID" }) })))
    expect((await client.execute("SELECT count(*) AS n FROM vitehub_webhook_endpoints")).rows[0]?.n).toBe(2)
  })

  it("refuses a late proof after the subscription changed or was deleted, and a second test while one runs", async () => {
    const subscription = await create()
    let release = () => {}
    hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const slow = call(ana, "webhooks.subscription-test", { id: subscription.id })
    await vi.waitFor(() => expect(posts).toHaveLength(1))
    expect(await call(ana, "webhooks.subscription-test", { id: subscription.id })).toMatchObject({ failure: { code: "WEBHOOKS_SUBSCRIPTION_INVALID" }, ok: false })
    const changed = await value<{ subscription: Sub }>(ana, "webhooks.subscription-update", { id: subscription.id, name: "Renamed", rotateSecret: true })
    release()
    expect(await slow).toMatchObject({ failure: { code: "WEBHOOKS_SUBSCRIPTION_INVALID" }, ok: false })
    expect(await value<{ subscriptions: Sub[] }>(ana, "webhooks.subscriptions")).toMatchObject({ subscriptions: [{ id: changed.subscription.id, state: "unverified" }] })

    hold = new Promise<void>((resolve) => {
      release = resolve
    })
    vi.setSystemTime(Date.now() + 11_000)
    const doomed = call(ana, "webhooks.subscription-test", { id: subscription.id })
    await vi.waitFor(() => expect(posts).toHaveLength(2))
    await value(ana, "webhooks.subscription-delete", { id: subscription.id })
    release()
    expect(await doomed).toMatchObject({ failure: { code: "WEBHOOKS_ENDPOINT_NOT_FOUND" }, ok: false })
    expect((await client.execute("SELECT count(*) AS n FROM vitehub_webhook_endpoints")).rows[0]?.n).toBe(0)
  })

  it("never lets a generic member lookup pick a personal subscription", async () => {
    await create()
    expect(await getMemberEndpoint("user_ana")).toEqual([undefined, null])
  })

  it("stops a subscription delivery, also on a retry, once the subscription policy is removed", async () => {
    const subscription = await activate()
    statuses = [500, 500, 500, 500, 500, 500]
    await emit(comment("/guide"))
    const sent = () => posts.filter(post => post.headers.get("x-vitehub-event") === "comments.comment").length
    const before = sent()
    expect(before).toBeGreaterThan(0)
    configureUserSubscriptions(undefined)
    vi.setSystemTime(Date.now() + 3_600_000)
    await flush()
    expect(sent()).toBe(before)
    const [row] = (await client.execute({ sql: "SELECT state FROM vitehub_webhook_deliveries WHERE webhook = ?", args: [`@${subscription.id}`] })).rows
    expect(row?.state).toBe("cancelled")
  })

  it("keeps the trusted hosts of members and of users apart", async () => {
    const memberHost = "203.0.113.20"
    configureUserSubscriptions({ events: ["comments.comment"], trustedHosts: [host], authorize: () => true, members: { trustedHosts: [memberHost], authorize: () => ({ action: "allow" }) } })
    const [, user] = await createMemberEndpoint({ owner: "user_ana", name: "Agent", address: "a", kind: "url", url: `https://${host}/agent`, secret: "whsec_agent", hosts: [host, memberHost] })
    const [, member] = await createMemberEndpoint({ owner: "user_ana", name: "Agent", address: "b", kind: "url", url: `https://${memberHost}/agent`, secret: "whsec_agent", hosts: [host, memberHost] })
    if (!user || !member) throw new Error("the endpoints were not created")
    const event = { id: "evt_hosts", name: "comments.comment", data: {}, emittedAt: clock }
    expect((await sendMemberEvent("user_ana", user.id, event))[1]?.status).toBe("failed")
    expect((await sendMemberEvent("user_ana", member.id, event))[1]?.status).toBe("sent")
    expect(posts.map(post => new URL(post.url).host)).toEqual([memberHost])
  })

  it("explains a policy it cannot use with an owner diagnostic", () => {
    expect(() => configureUserSubscriptions({ events: ["workflow.failed"], trustedHosts: [host], authorize: () => true })).toThrow(expect.objectContaining({ code: "WEBHOOKS_SUBSCRIPTIONS_CONFIG_INVALID" }))
    expect(() => configureUserSubscriptions({ events: ["comments.comment"], trustedHosts: ["https://x.example"], authorize: () => true })).toThrow(expect.objectContaining({ code: "WEBHOOKS_SUBSCRIPTIONS_CONFIG_INVALID" }))
  })

  it("cancels delivery when a subscription is disabled or rotated during authorization (TOCTOU)", async () => {
    const disabled = await activate()
    allowed = async (access) => {
      if (access.phase === "send") {
        await client.execute({ sql: "UPDATE vitehub_webhook_endpoints SET disabled_at = ?, disabled_by = ? WHERE id = ?", args: [Date.now(), "admin", disabled.id] })
      }
      return true
    }
    posts = []
    await emit(comment("/guide", "evt_toctou_disable"))
    expect(posts).toHaveLength(0)
    const [disabledDelivery] = (await client.execute({ sql: "SELECT state, last_error FROM vitehub_webhook_deliveries WHERE webhook = ?", args: [`@${disabled.id}`] })).rows
    expect(disabledDelivery).toMatchObject({ state: "cancelled", last_error: expect.stringContaining("changed during authorization") })

    allowed = () => true
    const rotated = await activate(tom)
    allowed = async (access) => {
      if (access.phase === "send") {
        await client.execute({ sql: "UPDATE vitehub_webhook_endpoints SET sealed = ? WHERE id = ?", args: ["rotated-sealed-value", rotated.id] })
      }
      return true
    }
    posts = []
    await emit(comment("/guide", "evt_toctou_rotate"))
    expect(posts).toHaveLength(0)
    const [rotatedDelivery] = (await client.execute({ sql: "SELECT state, last_error FROM vitehub_webhook_deliveries WHERE webhook = ?", args: [`@${rotated.id}`] })).rows
    expect(rotatedDelivery).toMatchObject({ state: "cancelled", last_error: expect.stringContaining("changed during authorization") })
  })
})
