import { createHmac } from "node:crypto"

import { afterEach, describe, expect, it, vi } from "vitest"

import { stripe, webhook } from "../src/adapters.ts"
import { defineChannel } from "../src/index.ts"
import { handleChannelWebhook, setChannelRuntimeRegistry } from "../src/server.ts"
import { openWebhookInbox, replayWebhookInbox, type WebhookStateAdapter } from "../src/server/internal.ts"

import type { ChannelHandler } from "../src/index.ts"

const secret = "whsec_test"

function stripeRequest(body: string, key = secret, at = Math.floor(Date.now() / 1000)): Request {
  const signature = createHmac("sha256", key).update(`${at}.${body}`).digest("hex")
  return new Request("https://app.test/_vitehub/channels/payments", { method: "POST", body, headers: { "content-type": "application/json", "stripe-signature": `t=${at},v1=${signature}` } })
}

function useStripeChannel(paid: ChannelHandler) {
  setChannelRuntimeRegistry({ payments: () => Promise.resolve(defineChannel({ adapter: stripe(), on: { "invoice.paid": paid } })) })
}

afterEach(() => {
  setChannelRuntimeRegistry(undefined)
  vi.unstubAllEnvs()
})

describe("handleChannelWebhook()", () => {
  it("receives a signed Stripe event once, without an Agent", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret)
    const paid = vi.fn<ChannelHandler>()
    useStripeChannel(paid)
    const body = JSON.stringify({ id: "evt_1", type: "invoice.paid", data: { object: { id: "in_1" } } })

    const first = await handleChannelWebhook("payments", stripeRequest(body))
    const second = await handleChannelWebhook("payments", stripeRequest(body))

    expect(first.status).toBe(200)
    await expect(first.json()).resolves.toMatchObject({ accepted: true, id: "evt_1", name: "invoice.paid", status: "handled" })
    await expect(second.json()).resolves.toMatchObject({ status: "duplicate" })
    expect(paid).toHaveBeenCalledOnce()
    expect(paid.mock.calls[0]![0]).toMatchObject({ id: "evt_1", name: "invoice.paid", data: { data: { object: { id: "in_1" } } } })
  })

  it("answers 401 for a bad signature and runs nothing", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret)
    const paid = vi.fn<ChannelHandler>()
    useStripeChannel(paid)

    const response = await handleChannelWebhook("payments", stripeRequest(JSON.stringify({ id: "evt_2", type: "invoice.paid" }), "whsec_other"))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({ error: { code: "CHANNEL_WEBHOOK_UNVERIFIED" } })
    expect(paid).not.toHaveBeenCalled()
  })

  it("accepts any secret of a rotation list", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", `whsec_old, ${secret}`)
    const paid = vi.fn<ChannelHandler>()
    useStripeChannel(paid)

    const response = await handleChannelWebhook("payments", stripeRequest(JSON.stringify({ id: "evt_3", type: "invoice.paid" })))

    expect(response.status).toBe(200)
    expect(paid).toHaveBeenCalledOnce()
  })

  it("gives each custom verification attempt a readable request during rotation", async () => {
    const resolveSecret = vi.fn(() => "old, current")
    const handler = vi.fn<ChannelHandler>()
    const verify = vi.fn(async ({ request, secret }: { request: Request, secret: string }) => {
      return await request.text() === "{}" && secret === "current"
    })
    setChannelRuntimeRegistry({ builds: () => Promise.resolve(defineChannel({ adapter: webhook({ secret: resolveSecret, signature: { verify } }), on: { webhook: handler } })) })
    const request = new Request("https://app.test/_vitehub/channels/builds", { method: "POST", body: "{}" })

    const response = await handleChannelWebhook("builds", request, { requireSignature: true })

    expect(response.status).toBe(200)
    expect(resolveSecret).toHaveBeenCalledOnce()
    expect(verify).toHaveBeenCalledTimes(2)
    expect(handler).toHaveBeenCalledOnce()
  })

  it("rejects disabled verification on a signed-only route", async () => {
    const resolveSecret = vi.fn(() => false as const)
    const handler = vi.fn<ChannelHandler>()
    setChannelRuntimeRegistry({ builds: () => Promise.resolve(defineChannel({ adapter: webhook({ secret: resolveSecret, signature: "bearer" }), on: { webhook: handler } })) })

    const response = await handleChannelWebhook("builds", new Request("https://app.test/", { method: "POST", body: "{}" }), { requireSignature: true })

    expect(response.status).toBe(401)
    expect(resolveSecret).toHaveBeenCalledOnce()
    expect(handler).not.toHaveBeenCalled()
  })

  it("answers 401 without calling a custom verifier when its header is missing", async () => {
    vi.stubEnv("WEBHOOK_SECRET", "current")
    const handler = vi.fn<ChannelHandler>()
    const verify = vi.fn(() => true)
    setChannelRuntimeRegistry({ builds: () => Promise.resolve(defineChannel({ adapter: webhook({ header: "x-signature", secret: "WEBHOOK_SECRET", signature: { verify } }), on: { webhook: handler } })) })

    const response = await handleChannelWebhook("builds", new Request("https://app.test/_vitehub/channels/builds", { method: "POST", body: "{}" }))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({ error: { code: "CHANNEL_WEBHOOK_UNVERIFIED" } })
    expect(verify).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
  })

  it("answers 500 when the secret variable is unset", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "")
    useStripeChannel(vi.fn<ChannelHandler>())

    const response = await handleChannelWebhook("payments", stripeRequest("{}"))

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toMatchObject({ error: { code: "CHANNEL_WEBHOOK_SECRET_UNSET" } })
  })

  it.each([{ stateScope: "previous" }, { durableState: true }, { ackTimeout: false }] as const)("rejects Agent-only options at runtime: %o", async (options) => {
    const handler = vi.fn<ChannelHandler>()
    setChannelRuntimeRegistry({ builds: () => Promise.resolve(defineChannel({ adapter: webhook({ secret: false, ...options }), on: { webhook: handler } })) })

    const response = await handleChannelWebhook("builds", new Request("https://app.test/", { method: "POST", body: "{}" }))

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toMatchObject({ error: { code: "CHANNELS_WEBHOOK_NEEDS_AGENT", message: expect.stringContaining(Object.keys(options)[0]!) } })
    expect(handler).not.toHaveBeenCalled()
  })

  it("answers 503 when the handler throws, so the provider sends the delivery again", async () => {
    const handler = vi.fn<ChannelHandler>().mockRejectedValueOnce(new Error("down")).mockResolvedValue(undefined)
    setChannelRuntimeRegistry({ builds: () => Promise.resolve(defineChannel({ adapter: webhook({ secret: false, id: payload => (payload as { id: string }).id }), on: { webhook: handler } })) })
    const request = () => new Request("https://app.test/_vitehub/channels/builds", { method: "POST", body: JSON.stringify({ id: "b1" }) })

    const failed = await handleChannelWebhook("builds", request())
    const retried = await handleChannelWebhook("builds", request())

    expect(failed.status).toBe(503)
    await expect(failed.json()).resolves.toMatchObject({ error: { code: "CHANNEL_RECEIVE_FAILED" } })
    expect(retried.status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it("answers 404 for a Channel that does not receive webhooks", async () => {
    setChannelRuntimeRegistry({ alerts: () => Promise.resolve(defineChannel({ adapter: { kind: "log", send: () => ({ id: "1" }) } })) })

    const response = await handleChannelWebhook("alerts", new Request("https://app.test/", { method: "POST", body: "{}" }))

    expect(response.status).toBe(404)
  })
})

describe("replayWebhookInbox()", () => {
  it("reads hourly buckets in parallel, batches state lookups via getMany, and falls back to get", async () => {
    const createMemoryState = (withGetMany: boolean) => {
      const lists = new Map<string, unknown[]>()
      const cache = new Map<string, unknown>()
      let inFlightLists = 0
      let maxInFlightLists = 0
      let getCalls = 0
      let getManyCalls = 0
      const state: WebhookStateAdapter = {
        async acquireLock(threadId, ttlMs) { return { expiresAt: Date.now() + ttlMs, threadId, token: "t" } },
        async appendToList(key, value) { const list = lists.get(key) ?? []; list.push(value); lists.set(key, list) },
        async delete(key) { cache.delete(key) },
        async get(key) { getCalls += 1; return cache.get(key) ?? null },
        async getList(key) {
          inFlightLists += 1
          if (inFlightLists > maxInFlightLists) maxInFlightLists = inFlightLists
          await new Promise(resolve => setTimeout(resolve, 2))
          inFlightLists -= 1
          return [...(lists.get(key) ?? [])]
        },
        ...(withGetMany ? { async getMany(keys: readonly string[]) { getManyCalls += 1; return keys.map(key => cache.get(key) ?? null) } } : {}),
        async releaseLock() {},
        async set(key, value) { cache.set(key, value) },
      }
      return { getCalls: () => getCalls, getManyCalls: () => getManyCalls, maxInFlightLists: () => maxInFlightLists, reset: () => { getCalls = 0; getManyCalls = 0 }, state }
    }

    const batched = createMemoryState(true)
    const oldTime = new Date(Date.now() - 60_000).toISOString()
    for (let i = 0; i < 20; i++) {
      const entry = await openWebhookInbox({ keyPrefix: "wh:", state: batched.state }, {
        id: `settled-${i}`,
        receivedAt: oldTime,
        request: { body: "{}", headers: {}, method: "POST", url: "https://example.com/wh" },
        webhookId: "github",
      })
      await entry.settle()
    }
    const pending = await openWebhookInbox({ keyPrefix: "wh:", state: batched.state }, {
      id: "pending-1",
      receivedAt: oldTime,
      request: { body: "{\"ok\":true}", headers: { "content-type": "application/json" }, method: "POST", url: "https://example.com/wh" },
      webhookId: "github",
    })
    await pending.release()
    batched.reset()

    const replayed: string[] = []
    await replayWebhookInbox([{ keyPrefix: "wh:", state: batched.state }], Date.now(), async (request, webhookId) => {
      replayed.push(`${webhookId}:${await request.text()}`)
      return new Response("ok")
    })
    expect(batched.maxInFlightLists()).toBeGreaterThan(1)
    expect(batched.getManyCalls()).toBe(2)
    expect(replayed).toEqual(["github:{\"ok\":true}"])

    const fallback = createMemoryState(false)
    const fallbackEntry = await openWebhookInbox({ keyPrefix: "wh:", state: fallback.state }, {
      id: "pending-2",
      receivedAt: oldTime,
      request: { body: "{\"fallback\":true}", headers: {}, method: "POST", url: "https://example.com/wh" },
      webhookId: "stripe",
    })
    await fallbackEntry.release()
    fallback.reset()
    const fallbackReplayed: string[] = []
    await replayWebhookInbox([{ keyPrefix: "wh:", state: fallback.state }], Date.now(), async (request, webhookId) => {
      fallbackReplayed.push(`${webhookId}:${await request.text()}`)
      return new Response("ok")
    })
    expect(fallback.getManyCalls()).toBe(0)
    expect(fallback.getCalls()).toBeGreaterThan(0)
    expect(fallbackReplayed).toEqual(["stripe:{\"fallback\":true}"])
  })

  it("parallelizes independent openWebhookInbox and settle pairs and cleans up on pair failures", async () => {
    const cache = new Map<string, unknown>()
    const lists = new Map<string, unknown[]>()
    let active = 0
    let maxActiveOpen = 0
    let maxActiveSettle = 0
    let phase: "open" | "settle" = "open"
    const track = async <T>(run: () => T): Promise<T> => {
      active += 1
      if (phase === "open" && active > maxActiveOpen) maxActiveOpen = active
      if (phase === "settle" && active > maxActiveSettle) maxActiveSettle = active
      await new Promise(resolve => setTimeout(resolve, 5))
      try { return run() }
      finally { active -= 1 }
    }
    const baseState: WebhookStateAdapter = {
      async acquireLock(threadId, ttlMs) { return { expiresAt: Date.now() + ttlMs, threadId, token: "tok" } },
      async appendToList(key, value) { const list = lists.get(key) ?? []; list.push(value); lists.set(key, list) },
      async delete(key) { await track(() => { cache.delete(key) }) },
      async get(key) { return await track(() => cache.get(key) ?? null) },
      async getList(key) { return [...(lists.get(key) ?? [])] },
      async releaseLock() {},
      async set(key, value) { await track(() => { cache.set(key, value) }) },
    }
    const entry = {
      id: "pair-1",
      receivedAt: new Date().toISOString(),
      request: { body: "{}", headers: {}, method: "POST", url: "https://example.com/wh" },
      webhookId: "github",
    }
    const inbox = await openWebhookInbox({ keyPrefix: "wh:", state: baseState }, entry)
    expect(maxActiveOpen).toBe(2)
    phase = "settle"
    await inbox.settle()
    expect(maxActiveSettle).toBe(2)

    const deletedKeys: string[] = []
    let releasedLocks = 0
    const failGetState: WebhookStateAdapter = {
      ...baseState,
      async delete(key) { deletedKeys.push(key); cache.delete(key) },
      async get() { throw new Error("read failed") },
      async releaseLock() { releasedLocks += 1 },
      async set(key, value) { cache.set(key, value) },
    }
    await expect(openWebhookInbox({ keyPrefix: "wh:", state: failGetState }, { ...entry, id: "pair-fail-get" })).rejects.toThrow("read failed")
    expect(deletedKeys).toEqual(["wh:inbox:pair-fail-get:owner"])
    expect(releasedLocks).toBe(1)

    const deletedOnSetFail: string[] = []
    let releasedOnSetFail = 0
    const failSetState: WebhookStateAdapter = {
      ...baseState,
      async delete(key) { deletedOnSetFail.push(key) },
      async get() { return null },
      async releaseLock() { releasedOnSetFail += 1 },
      async set() { throw new Error("owner write failed") },
    }
    await expect(openWebhookInbox({ keyPrefix: "wh:", state: failSetState }, { ...entry, id: "pair-fail-set" })).rejects.toThrow("owner write failed")
    expect(deletedOnSetFail).toEqual([])
    expect(releasedOnSetFail).toBe(1)
  })

  it("skips settled and recent entries in batch, drops exhausted entries in parallel, and re-checks concurrently settled entries", async () => {
    const cache = new Map<string, unknown>()
    const lists = new Map<string, unknown[]>()
    let getManyCalls = 0
    let activeDeletes = 0
    let maxActiveDeletes = 0
    const state: WebhookStateAdapter = {
      async acquireLock(threadId, ttlMs) { return { expiresAt: Date.now() + ttlMs, threadId, token: "t" } },
      async appendToList(key, value) { const list = lists.get(key) ?? []; list.push(value); lists.set(key, list) },
      async delete(key) {
        activeDeletes += 1
        maxActiveDeletes = Math.max(maxActiveDeletes, activeDeletes)
        await new Promise(resolve => setTimeout(resolve, 5))
        cache.delete(key)
        cache.delete("wh:inbox:settled-during-cleanup")
        cache.set("wh:inbox:settled-during-cleanup:owner", { settled: true })
        activeDeletes -= 1
      },
      async get(key) { return cache.get(key) ?? null },
      async getList(key) { return [...(lists.get(key) ?? [])] },
      async getMany(keys) { getManyCalls += 1; return keys.map(key => cache.get(key) ?? null) },
      async releaseLock() {},
      async set(key, value) { cache.set(key, value) },
    }
    const now = Date.now()
    const bucket = Math.floor(now / 3_600_000)
    const oldIso = new Date(now - 60_000).toISOString()
    const recentIso = new Date(now + 60_000).toISOString()
    const index: Array<{ attempts: number, id: string }> = []
    const addStored = (id: string, receivedAt: string, attempts = 1, settled = false) => {
      index.push({ attempts, id })
      const key = `wh:inbox:${encodeURIComponent(id)}`
      cache.set(key, { attempts, id, receivedAt, request: { body: id, headers: {}, method: "POST", url: "https://example.com/wh" }, webhookId: "github" })
      if (settled) cache.set(`${key}:owner`, { settled: true })
    }
    for (let i = 0; i < 10; i++) addStored(`settled-${i}`, oldIso, 1, true)
    for (let i = 0; i < 5; i++) addStored(`recent-${i}`, recentIso, 1, false)
    for (let i = 0; i < 4; i++) addStored(`dropped-${i}`, oldIso, 3, false)
    addStored("settled-during-cleanup", oldIso)
    addStored("replay-1", oldIso, 1, false)
    addStored("replay-2-settled-concurrently", oldIso, 1, false)
    addStored("replay-3", oldIso, 1, false)
    lists.set(`wh:inbox-index:${bucket}`, index)

    const replayed: string[] = []
    await replayWebhookInbox([{ keyPrefix: "wh:", state }], now, async (request) => {
      const body = await request.text()
      replayed.push(body)
      if (body === "replay-1") {
        cache.set("wh:inbox:replay-2-settled-concurrently:owner", { settled: true })
      }
      return new Response("ok")
    })

    expect(replayed).toEqual(["replay-1", "replay-3"])
    expect(maxActiveDeletes).toBeGreaterThan(1)
    for (let i = 0; i < 4; i++) expect(cache.has(`wh:inbox:dropped-${i}`)).toBe(false)
    expect(getManyCalls).toBe(6)
  })
})
