import { emitRunFailed } from "@vite-hub/runtime/internal/run-failed"
import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { verifyWebhook } from "@vite-hub/env"
import { hubEventListener } from "@vite-hub/runtime/internal/hub-events"

import { createDrizzleWebhookEndpointStore, createDrizzleWebhookStore, webhooksTables } from "../src/database.ts"
import { configureMemberSubscriptions, createMemberEndpoint, defineWebhook, sendMemberEvent } from "../src/index.ts"
import { deliverWebhookWake, flushWebhookDelivery, getWebhookDelivery, installWebhooks, listWebhookDeliveries, redeliverWebhookDelivery } from "../src/runtime.ts"

import type { Client } from "@libsql/client"
import type { HubPackageEvent } from "@vite-hub/runtime/internal/hub-events"
import type { MemberAuthorization, MemberAuthorizeRequest } from "../src/index.ts"
import type { WebhookWake } from "../src/runtime.ts"

const host = "203.0.113.10"
const memberSecret = "whsec_member"
const fileSecret = "whsec_file"
let client: Client
let wakes: WebhookWake[] = []
let posts: Array<{ url: string, headers: Headers, body: string }> = []
let statuses: number[] = []
let retryAfter: string | undefined
let checks: MemberAuthorizeRequest[] = []
let answer: (request: MemberAuthorizeRequest) => MemberAuthorization

function event(overrides: Partial<HubPackageEvent> & { name: string }): HubPackageEvent {
  return { id: "evt_1", data: { form: "contact", submission: "s-1" }, emittedAt: 1_700_000_000_000, attempt: 1, listener: "@webhooks", ...overrides }
}

async function verified(post: { url: string, headers: Headers, body: string }, secretValue: string) {
  process.env.CHECK_SECRET = secretValue
  try {
    const [error] = await verifyWebhook(new Request(post.url, { method: "POST", headers: post.headers, body: post.body }), { provider: "github", secret: "CHECK_SECRET" })
    return error === undefined
  }
  finally {
    delete process.env.CHECK_SECRET
  }
}

function emit(input: HubPackageEvent) {
  const listener = hubEventListener("@webhooks")
  if (!listener) throw new Error("@webhooks is not registered")
  return Promise.resolve(listener.handler(input))
}

function install(events: readonly string[] = []) {
  const db = drizzle({ client })
  const store = createDrizzleWebhookStore(db)
  installWebhooks({
    webhooks: events.length ? { invoices: defineWebhook({ url: "HOOK_URL", secret: "HOOK_SECRET", events }) } : {},
    store,
    endpoints: createDrizzleWebhookEndpointStore(db),
    wake: async (wake) => {
      wakes.push(wake)
      return [undefined, undefined] as const
    },
  })
  return store
}

async function subscribe(owner = "user_ana") {
  let endpointId = ""
  configureMemberSubscriptions({
    trustedHosts: [host],
    authorize: (request) => {
      checks.push(request)
      return answer(request)
    },
    events: { matches: name => name === "review.approved", endpoints: () => [endpointId] },
  })
  const [error, endpoint] = await createMemberEndpoint({ owner, name: "Thread", kind: "url", url: `https://${host}/hooks/abc?token=private-token`, secret: memberSecret, hosts: [host] })
  if (error) throw error
  endpointId = endpoint.id
  return endpoint
}

async function subscribeMany(count: number) {
  const ids: string[] = []
  configureMemberSubscriptions({
    trustedHosts: [host],
    authorize: (request) => {
      checks.push(request)
      return answer(request)
    },
    events: { matches: name => name === "review.approved", endpoints: () => ids },
  })
  for (let index = 0; index < count; index++) {
    const [error, endpoint] = await createMemberEndpoint({ owner: `user_${index}`, name: "Thread", kind: "url", url: `https://${host}/hooks/${index}`, secret: memberSecret, hosts: [host] })
    if (error) throw error
    ids.push(endpoint.id)
  }
  return ids
}

beforeEach(async () => {
  wakes = []
  posts = []
  statuses = []
  retryAfter = undefined
  checks = []
  answer = () => ({ action: "allow" })
  process.env.VITEHUB_WEBHOOKS_KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  process.env.HOOK_URL = `https://${host}/not-visible`
  process.env.HOOK_SECRET = fileSecret
  client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${webhooksTables.join(";\n")};`)
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
    const request = new Request(input, init)
    posts.push({ url: request.url, headers: request.headers, body: await request.text() })
    return new Response("ok", { status: statuses.shift() ?? 202, headers: retryAfter ? { "retry-after": retryAfter } : {} })
  })
})

afterEach(() => {
  vi.useRealTimers()
  configureMemberSubscriptions(undefined)
  vi.unstubAllGlobals()
  delete process.env.VITEHUB_WEBHOOKS_KEY
  delete process.env.HOOK_URL
  delete process.env.HOOK_SECRET
  client.close()
})

describe("events to a webhook of the app", () => {
  it("takes listed events in a code-only app and leaves failed runs to onRunFailed", async () => {
    install(["forms.submit", "workflow.failed", "@payment.failed", "@queue.failed"])
    expect(hubEventListener("@webhooks")?.matches("payment.failed")).toBe(false)
    expect(hubEventListener("@webhooks")?.matches("queue.failed")).toBe(false)
    const listener = hubEventListener("@webhooks")
    expect(listener?.matches("forms.submit")).toBe(true)
    expect(listener?.matches("comments.comment")).toBe(false)
    expect(listener?.matches("workflow.failed")).toBe(false)
  })

  it.each(["payment.failed", "queue.failed"])("still delivers an app event named %s", async (name) => {
    install([name])
    const failure = { error: { message: "failed" }, failedAt: "2026-11-18T03:00:00.000Z" }
    await emitRunFailed({ ...failure, event: "payment.failed", order: "order-1" })
    await emitRunFailed({ ...failure, event: "queue.failed", queue: "mail", jobId: "job-1" })
    expect(wakes).toHaveLength(0)
    expect(hubEventListener("@webhooks")?.matches(name)).toBe(true)
    await emit(event({ name }))
    for (const wake of wakes.slice()) await deliverWebhookWake(wake)
    expect(posts).toHaveLength(1)
    expect(JSON.parse(posts[0]!.body)).toMatchObject({ event: name, id: "evt_1", data: { submission: "s-1" } })
  })

  it("sends one signed post per event id, even when the fan-out runs twice", async () => {
    install(["forms.submit"])
    await emit(event({ name: "forms.submit" }))
    await emit(event({ name: "forms.submit" }))
    expect(wakes.length).toBeGreaterThanOrEqual(1)
    for (const wake of wakes.slice()) await deliverWebhookWake(wake)
    expect(posts).toHaveLength(1)
    expect(posts[0]!.headers.get("x-vitehub-event")).toBe("forms.submit")
    expect(await verified(posts[0]!, fileSecret)).toBe(true)
    expect(JSON.parse(posts[0]!.body)).toMatchObject({ id: "evt_1", event: "forms.submit", data: { submission: "s-1" } })
    const [, deliveries] = await listWebhookDeliveries()
    expect(deliveries).toHaveLength(1)
    expect(JSON.stringify(deliveries)).not.toContain("not-visible")
  })

  it("keeps the delivery when the Queue wake fails, so the retry finds it and wakes again", async () => {
    const db = drizzle({ client })
    let broken = true
    installWebhooks({
      webhooks: { invoices: defineWebhook({ url: "HOOK_URL", secret: "HOOK_SECRET", events: ["forms.submit"] }) },
      store: createDrizzleWebhookStore(db),
      wake: async (wake) => {
        if (broken) return [new Error("down"), undefined] as const
        wakes.push(wake)
        return [undefined, undefined] as const
      },
    })
    await expect(emit(event({ name: "forms.submit" }))).rejects.toMatchObject({ code: "WEBHOOKS_WAKE_FAILED" })
    broken = false
    await emit(event({ name: "forms.submit" }))
    expect(wakes).toHaveLength(1)
    expect((await listWebhookDeliveries())[1]).toHaveLength(1)
  })
})

describe("member subscriptions", () => {
  it("delivers an authorized event signed, sealed, and once per endpoint and event id", async () => {
    install()
    await subscribe()
    expect(checks.map(check => check.phase)).toEqual(["create"])
    await emit(event({ name: "review.approved", data: { documentId: "D" } }))
    await emit(event({ name: "review.approved", data: { documentId: "D" } }))
    expect(posts).toHaveLength(1)
    expect(posts[0]!.headers.get("x-vitehub-event")).toBe("review.approved")
    expect(await verified(posts[0]!, memberSecret)).toBe(true)
    expect(checks.at(-1)).toMatchObject({ phase: "send", event: "review.approved", body: { data: { documentId: "D" } } })
    expect(JSON.stringify(checks)).not.toContain("private-token")
    const [, deliveries] = await listWebhookDeliveries()
    expect(deliveries).toEqual([expect.objectContaining({ state: "sent", body: null })])
  })

  it("cancels a send for the wrong resource and posts nothing", async () => {
    install()
    await subscribe()
    answer = request => (request.body as { data: { documentId: string } }).data.documentId === "mine" ? { action: "allow" } : { action: "cancel", reason: "not your document" }
    await emit(event({ name: "review.approved", data: { documentId: "other" } }))
    expect(posts).toHaveLength(0)
    expect((await listWebhookDeliveries())[1]).toEqual([expect.objectContaining({ state: "cancelled", lastError: "not authorized: not your document" })])
  })

  it.each([429, 503])("honors Retry-After after HTTP %i without spending an early retry", async (status) => {
    install()
    await subscribe()
    vi.useFakeTimers({ toFake: ["Date"] })
    const start = Date.UTC(2026, 0, 1)
    vi.setSystemTime(start)
    statuses = [status]
    retryAfter = status === 429 ? "600" : new Date(start + 600_000).toUTCString()
    await emit(event({ name: "review.approved" }))
    vi.setSystemTime(start + 10_000)
    await deliverWebhookWake(wakes[0])
    expect(posts).toHaveLength(1)
    expect((await listWebhookDeliveries())[1]).toMatchObject([{ state: "pending", attempts: 1, dueAt: start + 600_000 }])
    vi.setSystemTime(start + 600_000)
    await deliverWebhookWake(wakes.at(-1))
    expect(posts).toHaveLength(2)
    expect((await listWebhookDeliveries())[1]).toMatchObject([{ state: "sent", attempts: 2 }])
  })

  it("stops after HTTP 410 even if the recovery job runs", async () => {
    install()
    await subscribe()
    statuses = [410]
    await emit(event({ name: "review.approved" }))
    await deliverWebhookWake(wakes[0])
    expect(posts).toHaveLength(1)
    expect((await listWebhookDeliveries())[1]).toMatchObject([{ state: "dead", lastStatus: 410, attempts: 1 }])
  })

  it("stops a queued retry when the member lost access", async () => {
    install()
    await subscribe()
    statuses = [503]
    await emit(event({ name: "review.approved" }))
    expect(posts).toHaveLength(1)
    expect(wakes.length).toBeGreaterThan(0)
    answer = () => ({ action: "cancel", reason: "removed from the team" })
    for (const wake of wakes.slice()) await deliverWebhookWake(wake)
    expect(posts).toHaveLength(1)
    expect(checks.at(-1)?.phase).toBe("retry")
    expect((await listWebhookDeliveries())[1]).toEqual([expect.objectContaining({ state: "cancelled" })])
  })

  it("asks again before a redelivery and before a flush, and never posts on a refusal", async () => {
    install()
    const endpoint = await subscribe()
    await emit(event({ name: "review.approved" }))
    const [, [sent]] = await listWebhookDeliveries() as [undefined, Array<{ id: string }>]
    answer = () => ({ action: "cancel" })
    const redelivered = await redeliverWebhookDelivery(sent!.id, { caller: { id: "user_ana" } })
    expect(redelivered[1]).toMatchObject({ status: "cancelled" })
    expect(checks.at(-1)?.phase).toBe("redeliver")
    expect(posts).toHaveLength(1)
    expect(endpoint.owner).toBe("user_ana")
    answer = () => ({ action: "allow" })
    statuses = [503]
    const [, retried] = await sendMemberEvent("user_ana", endpoint.id, event({ id: "evt_2", name: "review.approved" }))
    expect(retried).toMatchObject({ status: "pending" })
    answer = () => ({ action: "cancel" })
    const [flushError] = await flushWebhookDelivery(retried!.id, { caller: { id: "user_ana" } })
    expect(flushError).toMatchObject({ code: "WEBHOOKS_MEMBER_DENIED" })
    expect(checks.at(-1)?.phase).toBe("flush")
    expect((await getWebhookDelivery(retried!.id))[1]).toMatchObject({ state: "cancelled" })
    expect(posts).toHaveLength(2)
  })

  it("defers without spending an attempt, then posts when access is back", async () => {
    install()
    await subscribe()
    vi.useFakeTimers({ toFake: ["Date"] })
    const start = Date.now()
    answer = () => ({ action: "defer", delayMs: 60_000 })
    await emit(event({ name: "review.approved" }))
    expect(posts).toHaveLength(0)
    const [, [deferred]] = await listWebhookDeliveries() as [undefined, Array<{ id: string, state: string, attempts: number }>]
    expect(deferred).toMatchObject({ state: "pending", attempts: 0 })
    answer = () => ({ action: "allow" })
    vi.setSystemTime(start + 10_000)
    await deliverWebhookWake(wakes[0])
    expect(posts).toHaveLength(0)
    expect((await getWebhookDelivery(deferred!.id))[1]).toMatchObject({ state: "pending", attempts: 0 })
    vi.setSystemTime(start + 60_000)
    for (const wake of wakes.slice()) await deliverWebhookWake(wake)
    expect(posts).toHaveLength(1)
  })

  it("cancels a deferral when there is no Queue", async () => {
    const db = drizzle({ client })
    installWebhooks({ webhooks: {}, store: createDrizzleWebhookStore(db), endpoints: createDrizzleWebhookEndpointStore(db) })
    await subscribe()
    answer = () => ({ action: "defer" })
    await emit(event({ name: "review.approved" }))
    expect((await listWebhookDeliveries())[1]).toMatchObject([{ state: "cancelled", lastError: expect.stringContaining("Queue") }])
    expect(posts).toHaveLength(0)
  })

  it("applies delay, target and body on the actual flush attempt", async () => {
    install()
    const endpoint = await subscribe()
    vi.useFakeTimers({ toFake: ["Date"] })
    const caller = { caller: { id: endpoint.owner } }
    statuses = [503]
    const [, sent] = await sendMemberEvent(endpoint.owner, endpoint.id, event({ name: "review.approved" }))
    answer = () => ({ action: "defer", delayMs: 60_000 })
    expect((await flushWebhookDelivery(sent!.id, caller))[1]).toMatchObject({ state: "pending", dueAt: Date.now() + 60_000 })
    answer = ({ phase }) => phase === "flush" ? { action: "allow", url: `https://${host}/flush`, secret: "moved", body: { redacted: true } } : { action: "cancel" }
    expect((await flushWebhookDelivery(sent!.id, caller))[1]).toMatchObject({ state: "sent" })
    for (const wake of wakes.slice()) await deliverWebhookWake(wake)
    expect(posts).toHaveLength(2)
    expect(posts[1]).toMatchObject({ url: `https://${host}/flush`, body: '{"redacted":true}' })
    expect(await verified(posts[1]!, "moved")).toBe(true)
  })

  it("keeps terminal member and app deliveries after a partial fan-out error", async () => {
    const store = install(["review.approved"])
    const endpoint = await subscribe()
    const record = store.recordOnce
    let broken = true
    store.recordOnce = async (send) => {
      if (broken && send.webhook === "invoices") throw new Error("temporarily unavailable")
      return await record(send)
    }
    const input = event({ name: "review.approved" })
    answer = () => ({ action: "cancel" })
    await expect(emit(input)).rejects.toThrow("temporarily unavailable")
    answer = () => ({ action: "allow" })
    broken = false
    await emit(input)
    const [invoice] = await store.list({ webhook: "invoices" })
    const claim = await store.claim(invoice!.id, invoice!.revision, Date.now(), 0)
    await store.failed(claim!, { status: 503, error: "down" }, Date.now(), true)
    await emit(input)
    for (const wake of wakes.slice()) await deliverWebhookWake(wake)
    expect(await store.list({ webhook: `@${endpoint.id}` })).toMatchObject([{ state: "cancelled" }])
    expect(await store.list({ webhook: "invoices" })).toMatchObject([{ state: "dead" }])
    expect(posts).toHaveLength(0)
  })

  it("posts one event to six member endpoints at a time, once each", async () => {
    install()
    const ids = await subscribeMany(12)
    let open = 0
    let most = 0
    let release = () => {}
    let full = new Promise<void>(resolve => (release = resolve))
    vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
      const request = new Request(input, init)
      posts.push({ url: request.url, headers: request.headers, body: await request.text() })
      most = Math.max(most, ++open)
      const round = full
      if (open === 6) {
        release()
        full = new Promise<void>(resolve => (release = resolve))
      }
      await Promise.race([round, new Promise(resolve => setTimeout(resolve, 200))])
      open--
      return new Response("ok", { status: 202 })
    })
    await emit(event({ name: "review.approved" }))
    await emit(event({ name: "review.approved" }))
    expect(most).toBe(6)
    expect(posts.map(post => new URL(post.url).pathname).toSorted()).toEqual(ids.map((_, index) => `/hooks/${index}`).toSorted())
    for (const post of posts) expect(await verified(post, memberSecret)).toBe(true)
    expect(checks.filter(check => check.phase === "send").map(check => check.endpoint.id).toSorted()).toEqual(ids.toSorted())
    const [, deliveries] = await listWebhookDeliveries()
    expect(deliveries!.map(delivery => [delivery.webhook, delivery.state]).toSorted()).toEqual(ids.map(id => [`@${id}`, "sent"]).toSorted())
  })

  it("posts to the other member endpoints while one receiver does not answer", async () => {
    install()
    const ids = await subscribeMany(12)
    let answerDead = (_response: Response) => {}
    vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit) => {
      const request = new Request(input, init)
      posts.push({ url: request.url, headers: request.headers, body: await request.text() })
      if (new URL(request.url).pathname !== "/hooks/0") return new Response("ok", { status: 202 })
      return await new Promise<Response>(resolve => (answerDead = resolve))
    })
    const sent = emit(event({ name: "review.approved" }))
    await vi.waitFor(() => expect(posts).toHaveLength(12))
    answerDead(new Response("down", { status: 503 }))
    await sent
    await emit(event({ name: "review.approved" }))
    expect(posts).toHaveLength(12)
    const [, deliveries] = await listWebhookDeliveries()
    expect(deliveries!.map(delivery => [delivery.webhook, delivery.state, delivery.attempts]).toSorted())
      .toEqual(ids.map((id, index) => [`@${id}`, index === 0 ? "pending" : "sent", 1]).toSorted())
  })

  it("checks the effective host after the policy replaces a retired destination", async () => {
    install()
    const endpoint = await subscribe()
    const migrated = "203.0.113.11"
    configureMemberSubscriptions({ trustedHosts: [migrated], authorize: () => ({ action: "allow", url: `https://${migrated}/moved`, secret: "changed" }) })
    await sendMemberEvent(endpoint.owner, endpoint.id, event({ name: "review.approved" }))
    expect(posts[0]?.url).toBe(`https://${migrated}/moved`)
    configureMemberSubscriptions({ trustedHosts: [migrated], authorize: () => ({ action: "allow" }) })
    const [, refused] = await sendMemberEvent(endpoint.owner, endpoint.id, event({ name: "review.approved", id: "evt_2" }))
    expect(refused?.status).toBe("failed")
    expect(posts).toHaveLength(1)
  })

  it("posts to the current target and body that the app resolves", async () => {
    install()
    await subscribe()
    answer = () => ({ action: "allow", url: `https://${host}/moved`, secret: "whsec_moved", body: { redacted: true } })
    await emit(event({ name: "review.approved" }))
    expect(posts).toHaveLength(1)
    expect(new URL(posts[0]!.url).pathname).toBe("/moved")
    expect(posts[0]!.body).toBe(JSON.stringify({ redacted: true }))
    expect(await verified(posts[0]!, "whsec_moved")).toBe(true)
  })

  it("refuses a target outside the trusted hosts", async () => {
    install()
    await subscribe()
    answer = () => ({ action: "allow", url: "https://198.51.100.7/moved", secret: "whsec_moved" })
    await emit(event({ name: "review.approved" }))
    expect(posts).toHaveLength(0)
    expect((await listWebhookDeliveries())[1]).toEqual([expect.objectContaining({ state: "dead" })])
  })

  it("denies the creation of an endpoint that the app does not authorize", async () => {
    install()
    configureMemberSubscriptions({ authorize: () => ({ action: "cancel", reason: "not a member" }) })
    const [error] = await createMemberEndpoint({ owner: "user_x", name: "Thread", kind: "url", url: `https://${host}/hooks/abc`, secret: memberSecret, hosts: [host] })
    expect(error).toMatchObject({ code: "WEBHOOKS_MEMBER_DENIED" })
  })
})
