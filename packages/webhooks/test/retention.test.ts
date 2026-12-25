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

it("finds old sent and dead deliveries by due time, so a wake does not read every finished delivery", async () => {
  const store = install()
  const execute = vi.spyOn(client, "execute")
  await store.prune({ sentBefore: now - 7 * day, deadBefore: now - 30 * day, limit: 100 })
  const statements: InStatement[] = execute.mock.calls.map(([statement]) => statement)
  execute.mockRestore()

  const plans: string[] = []
  for (const statement of statements) {
    if (typeof statement === "string") throw new Error("Expected a statement with arguments.")
    const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${statement.sql}`, args: statement.args })
    plans.push(...plan.rows.map(row => String(row.detail)).filter(detail => detail.includes("vitehub_webhook_deliveries_state")))
  }
  const byState = "SEARCH vitehub_webhook_deliveries USING INDEX vitehub_webhook_deliveries_state (state=?)"
  const byDueTime = "SEARCH vitehub_webhook_deliveries USING INDEX vitehub_webhook_deliveries_state (state=? AND due_at<?)"
  expect(plans).toEqual([byDueTime, byDueTime, byState, byDueTime])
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
