import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createDrizzleWebhookEndpointStore, createDrizzleWebhookStore, webhooksTables } from "../src/database.ts"
import { createMemberEndpoint, defineWebhook, sendToMemberEndpoint } from "../src/index.ts"
import { deliverWebhookWake, getWebhookDelivery, installWebhooks } from "../src/runtime.ts"

import type { Client, InStatement } from "@libsql/client"
import type { WebhookDeliveryState } from "../src/database.ts"
import type { WebhooksRetention } from "../src/index.ts"

const day = 24 * 60 * 60 * 1000
const now = Date.UTC(2026, 11, 1)

let client: Client

beforeEach(async () => {
  client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${webhooksTables.join(";\n")};`)
  vi.spyOn(Date, "now").mockReturnValue(now)
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })))
  vi.stubEnv("WEBHOOK_ORDERS_URL", "https://example.com/webhook")
  vi.stubEnv("WEBHOOK_ORDERS_SECRET", "orders-secret")
  vi.stubEnv("VITEHUB_WEBHOOKS_KEY", btoa(String.fromCharCode(...new Uint8Array(32).fill(7))))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  client.close()
})

function install(retention?: WebhooksRetention) {
  const db = drizzle({ client })
  const store = createDrizzleWebhookStore(db)
  installWebhooks({
    webhooks: { orders: defineWebhook({ url: "WEBHOOK_ORDERS_URL", secret: "WEBHOOK_ORDERS_SECRET" }) },
    store,
    endpoints: createDrizzleWebhookEndpointStore(db),
    retention,
  })
  return store
}

async function insert(id: string, state: WebhookDeliveryState, finishedDaysAgo: number) {
  const at = now - finishedDaysAgo * day
  await client.execute({
    sql: "INSERT INTO vitehub_webhook_deliveries (id, webhook, event, body, revision, count, state, attempts, due_at, created_at, updated_at) VALUES (?, 'orders', 'order.paid', '{}', 1, 1, ?, 1, ?, ?, ?)",
    args: [id, state, at, at, at],
  })
}

async function ids() {
  return (await client.execute("SELECT id FROM vitehub_webhook_deliveries ORDER BY id")).rows.map(row => String(row.id))
}

async function wakeOne(store: ReturnType<typeof install>) {
  const recorded = await store.record({ id: "whd_new", webhook: "orders", key: null, event: "order.paid", body: "{}", dueAt: now, now })
  await deliverWebhookWake(recorded)
}

it("deletes old sent, cancelled and dead deliveries on a wake, and keeps pending and sending ones", async () => {
  const store = install()
  await insert("whd_sent_old", "sent", 8)
  await insert("whd_sent_new", "sent", 6)
  await insert("whd_cancelled_old", "cancelled", 8)
  await client.execute({ sql: "UPDATE vitehub_webhook_deliveries SET due_at = ? WHERE id = 'whd_cancelled_old'", args: [now + day] })
  await insert("whd_dead_mid", "dead", 8)
  await insert("whd_dead_old", "dead", 31)
  await insert("whd_pending_old", "pending", 90)
  await insert("whd_sending_old", "sending", 90)

  await wakeOne(store)

  expect(await ids()).toEqual(["whd_dead_mid", "whd_new", "whd_pending_old", "whd_sending_old", "whd_sent_new"])
  expect(await store.get("whd_new")).toMatchObject({ state: "sent" })
})

it("deletes at most one batch on each wake", async () => {
  const store = install()
  for (let index = 0; index < 150; index++) await insert(`whd_old_${String(index).padStart(3, "0")}`, "sent", 8)

  await wakeOne(store)
  expect(await ids()).toHaveLength(51)
})

it("finds live old sent, cancelled and dead deliveries through the live-state partial index", async () => {
  const store = install()
  const explainPrune = async (options: { sentBefore: number | null, deadBefore: number | null, limit: number }) => {
    const execute = vi.spyOn(client, "execute")
    await store.prune(options)
    const statements: InStatement[] = execute.mock.calls.map(([statement]) => statement)
    execute.mockRestore()

    const plans: string[] = []
    for (const statement of statements) {
      if (typeof statement === "string") throw new Error("Expected a statement with arguments.")
      const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${statement.sql}`, args: statement.args })
      plans.push(...plan.rows.map(row => String(row.detail)).filter(detail => detail.includes("vitehub_webhook_deliveries_") && !detail.includes("sqlite_autoindex_")))
    }
    return plans
  }
  const byLiveState = "SEARCH vitehub_webhook_deliveries USING INDEX vitehub_webhook_deliveries_live_state (state=? AND updated_at<?)"
  expect(await explainPrune({ sentBefore: now - 7 * day, deadBefore: now - 30 * day, limit: 100 })).toEqual([
    byLiveState,
    byLiveState,
    byLiveState,
    byLiveState,
  ])
  expect(await explainPrune({ sentBefore: null, deadBefore: now - 30 * day, limit: 100 })).toEqual([byLiveState])
  expect(await explainPrune({ sentBefore: now - 7 * day, deadBefore: null, limit: 100 })).toEqual([
    byLiveState,
    byLiveState,
    byLiveState,
  ])
})

it("skips redacted tombstones when pruning live expired deliveries across all states", async () => {
  const store = install()
  const oldSent = now - 8 * day
  for (let index = 0; index < 20; index++) {
    await client.execute({
      sql: "INSERT INTO vitehub_webhook_deliveries (id, webhook, key, event, body, revision, count, state, attempts, due_at, created_at, updated_at) VALUES (?, '@whe_1', ?, 'comments.send', '', 1, 1, 'sent', 1, ?, ?, ?)",
      args: [`tomb_${index}`, `tomb_key_${index}`, oldSent, oldSent, oldSent],
    })
  }
  await client.execute({
    sql: "INSERT INTO vitehub_webhook_deliveries (id, webhook, key, event, body, revision, count, state, attempts, due_at, created_at, updated_at) VALUES ('live_ret', '@whe_1', 'live_key', 'comments.send', '{}', 1, 1, 'sent', 1, ?, ?, ?)",
    args: [oldSent, oldSent, oldSent],
  })
  await insert("live_sent", "sent", 8)
  await insert("live_cancelled", "cancelled", 8)
  await insert("live_dead", "dead", 31)
  await insert("fresh_sent", "sent", 1)

  expect(await store.prune({ sentBefore: now - 7 * day, deadBefore: now - 30 * day, limit: 10 })).toBe(4)
  expect(await store.prune({ sentBefore: now - 7 * day, deadBefore: now - 30 * day, limit: 10 })).toBe(0)
  const remaining = await client.execute("SELECT id, body FROM vitehub_webhook_deliveries WHERE id NOT LIKE 'tomb_%' ORDER BY id")
  expect(remaining.rows).toEqual([
    expect.objectContaining({ id: "fresh_sent", body: "{}" }),
    expect.objectContaining({ id: "live_ret", body: "" }),
  ])
})

it("drains full batches on the next wake and throttles partial batches for one minute", async () => {
  const store = install()
  const prune = vi.spyOn(store, "prune")
  for (let index = 0; index < 150; index++) await insert(`whd_old_${String(index).padStart(3, "0")}`, "sent", 8)

  const first = await store.record({ id: "whd_a", webhook: "orders", key: null, event: "order.paid", body: "{}", dueAt: now, now })
  const second = await store.record({ id: "whd_b", webhook: "orders", key: null, event: "order.paid", body: "{}", dueAt: now, now })
  await Promise.all([deliverWebhookWake(first), deliverWebhookWake(second)])
  expect(prune).toHaveBeenCalledTimes(1)
  expect(await ids()).toHaveLength(52)

  vi.spyOn(Date, "now").mockReturnValue(now + 59_999)
  const third = await store.record({ id: "whd_c", webhook: "orders", key: null, event: "order.paid", body: "{}", dueAt: now, now: now + 59_999 })
  await deliverWebhookWake(third)
  expect(prune).toHaveBeenCalledTimes(2)
  expect(await ids()).toHaveLength(3)

  vi.spyOn(Date, "now").mockReturnValue(now + 119_998)
  await deliverWebhookWake(third)
  expect(prune).toHaveBeenCalledTimes(2)

  vi.spyOn(Date, "now").mockReturnValue(now + 119_999)
  const fourth = await store.record({ id: "whd_d", webhook: "orders", key: null, event: "order.paid", body: "{}", dueAt: now, now: now + 119_999 })
  await deliverWebhookWake(fourth)
  expect(prune).toHaveBeenCalledTimes(3)
  expect(await ids()).toEqual(["whd_a", "whd_b", "whd_c", "whd_d"])
})

it("claims pending before expired and skips pruning on the second wake", async () => {
  const db = drizzle({ client })
  const store = createDrizzleWebhookStore(db)
  const wake = vi.fn().mockResolvedValue([undefined, undefined])
  installWebhooks({
    webhooks: { orders: defineWebhook({ url: "WEBHOOK_ORDERS_URL", secret: "WEBHOOK_ORDERS_SECRET" }) },
    store,
    wake,
  })
  await insert("whd_sent_old", "sent", 8)
  const first = await store.record({ id: "whd_first", webhook: "orders", key: null, event: "order.paid", body: "{}", dueAt: now, now })
  const second = await store.record({ id: "whd_second", webhook: "orders", key: null, event: "order.paid", body: "{}", dueAt: now, now })

  const claimExpired = vi.spyOn(store, "claimExpired")
  const execute = vi.spyOn(client, "execute")
  await deliverWebhookWake(first)
  expect(execute.mock.calls).toHaveLength(4)
  expect(claimExpired).not.toHaveBeenCalled()

  execute.mockClear()
  await deliverWebhookWake(second)
  expect(execute.mock.calls).toHaveLength(2)
  expect(claimExpired).not.toHaveBeenCalled()

  await client.execute({
    sql: "INSERT INTO vitehub_webhook_deliveries (id, webhook, event, body, revision, count, state, attempts, due_at, created_at, updated_at) VALUES ('whd_stuck', 'orders', 'order.paid', '{}', 1, 1, 'sending', 1, ?, ?, ?)",
    args: [now - 71_000, now - 71_000, now - 71_000],
  })
  await deliverWebhookWake({ id: "whd_stuck", revision: 1 })
  expect(claimExpired).toHaveBeenCalledTimes(1)
  expect(wake).toHaveBeenCalledTimes(1)
  expect(await store.get("whd_stuck")).toMatchObject({ state: "sent", attempts: 2 })
})

it("keeps a kind of delivery that retention sets to false", async () => {
  const store = install({ sent: false, dead: "1 day" })
  await insert("whd_sent_old", "sent", 400)
  await insert("whd_dead_old", "dead", 2)

  await wakeOne(store)
  expect(await ids()).toEqual(["whd_new", "whd_sent_old"])
})

it("deletes old deliveries on a member send, so an app without a Queue stays small", async () => {
  install()
  await insert("whd_sent_old", "sent", 8)
  const [, endpoint] = await createMemberEndpoint({ owner: "user_mei", name: "Claude Code", agent: "claude-code", kind: "inbox" })
  const [, sent] = await sendToMemberEndpoint("user_mei", { threads: ["thr_1"] }, { event: "comments.send", key: "inbox" })

  expect(endpoint).toBeDefined()
  expect(await ids()).toEqual([sent!.id])
})

it("rejects a retention that is not valid", () => {
  expect(() => install({ sent: "soon" as "7 days" })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
  expect(() => install({ dead: 30 as unknown as "30 days" })).toThrow(expect.objectContaining({ code: "WEBHOOKS_RETENTION_INVALID" }))
  expect(() => install({ keep: "1 day" } as WebhooksRetention)).toThrow(expect.objectContaining({ code: "WEBHOOKS_RETENTION_INVALID" }))
  for (const invalid of [false, 0, "", null, { sent: null }, { dead: null }]) {
    expect(() => install(invalid as WebhooksRetention)).toThrow(expect.objectContaining({ code: "WEBHOOKS_RETENTION_INVALID" }))
  }
})

it("keeps a member send's key without retaining the payload or exposing it in history", async () => {
  const store = install()
  await createMemberEndpoint({ owner: "user_mei", name: "Claude Code", agent: "claude-code", kind: "inbox" })
  const options = { event: "comments.send", key: "inbox" }
  const [, sent] = await sendToMemberEndpoint("user_mei", { threads: ["thr_1"] }, options)
  vi.spyOn(Date, "now").mockReturnValue(now + 8 * day)

  expect(await sendToMemberEndpoint("user_mei", { threads: ["thr_2"] }, options)).toEqual([undefined, sent])
  expect(await store.list()).toEqual([])
  expect((await getWebhookDelivery(sent!.id))[0]?.code).toBe("WEBHOOKS_DELIVERY_NOT_FOUND")
  expect((await client.execute("SELECT length(body) AS size FROM vitehub_webhook_deliveries")).rows.map(row => row.size)).toEqual([0])
})

it("redacts old keyed payloads after member endpoints are disabled", async () => {
  install()
  await createMemberEndpoint({ owner: "user_mei", name: "Claude Code", agent: "claude-code", kind: "inbox" })
  const [, sent] = await sendToMemberEndpoint("user_mei", { threads: ["thr_1"] }, { event: "comments.send", key: "inbox" })
  vi.spyOn(Date, "now").mockReturnValue(now + 8 * day)
  const store = createDrizzleWebhookStore(drizzle({ client }))
  installWebhooks({ store, webhooks: { orders: defineWebhook({ url: "WEBHOOK_ORDERS_URL", secret: "WEBHOOK_ORDERS_SECRET" }) } })
  await wakeOne(store)

  expect((await getWebhookDelivery(sent!.id))[0]?.code).toBe("WEBHOOKS_DELIVERY_NOT_FOUND")
  const result = await client.execute({ sql: "SELECT body, key, state FROM vitehub_webhook_deliveries WHERE id = ?", args: [sent!.id] })
  expect(result.rows[0]).toMatchObject({ body: "", key: "inbox", state: "sent" })
})

it("skips claimExpired on stale debounced wakes and reports accurate memberResults failure streaks", async () => {
  const db = drizzle({ client })
  const store = createDrizzleWebhookStore(db)
  installWebhooks({
    webhooks: { orders: defineWebhook({ url: "WEBHOOK_ORDERS_URL", secret: "WEBHOOK_ORDERS_SECRET", debounce: "5s" }) },
    store,
    wake: async () => [undefined, undefined] as const,
  })
  const first = await store.record({ id: "whd_deb", webhook: "orders", key: "k", event: "order.paid", body: "{}", dueAt: now + 5_000, now })
  await store.record({ id: "whd_deb_2", webhook: "orders", key: "k", event: "order.paid", body: "{}", dueAt: now + 10_000, now: now + 100 })
  await deliverWebhookWake({ id: first.id, revision: 1 })

  const claimExpired = vi.spyOn(store, "claimExpired")
  const get = vi.spyOn(store, "get")
  await deliverWebhookWake({ id: first.id, revision: 1 })
  expect(claimExpired).not.toHaveBeenCalled()
  expect(get).toHaveBeenCalledTimes(1)

  const insertMember = async (id: string, webhook: string, state: WebhookDeliveryState, at: number) => {
    await client.execute({
      sql: "INSERT INTO vitehub_webhook_deliveries (id, webhook, event, body, revision, count, state, attempts, last_status, last_error, due_at, created_at, updated_at) VALUES (?, ?, 'comments.comment', '{}', 1, 1, ?, 1, ?, ?, ?, ?, ?)",
      args: [id, webhook, state, state === "dead" ? 500 : 200, state === "dead" ? "HTTP 500" : null, at, at, at],
    })
  }
  await insertMember("m1", "@ep_ok", "dead", now - 3000)
  await insertMember("m2", "@ep_ok", "sent", now - 1000)
  await insertMember("m3", "@ep_dead", "sent", now - 4000)
  await insertMember("m4", "@ep_dead", "dead", now - 3000)
  await insertMember("m5", "@ep_dead", "dead", now - 2000)
  await insertMember("m6", "@ep_dead", "dead", now - 1000)

  const results = await store.memberResults(["@ep_ok", "@ep_dead", "@ep_none"])
  expect(results.get("@ep_ok")).toMatchObject({ state: "sent", failures: 0 })
  expect(results.get("@ep_dead")).toMatchObject({ state: "dead", failures: 3 })
  expect(results.has("@ep_none")).toBe(false)
})
