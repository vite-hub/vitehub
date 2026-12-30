import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { describe, expect, it, vi } from "vitest"

import { createDrizzleWebhookEndpointStore, createDrizzleWebhookStore, webhooksTables } from "../src/database.ts"

import type { Client, InArgs, InStatement } from "@libsql/client"
import type { WebhookDeliveryState } from "../src/database.ts"

async function openStore() {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${webhooksTables.join(";\n")};`)
  return { client, store: createDrizzleWebhookStore(drizzle({ client })) }
}

async function insertDelivery(client: Client, row: {
  id: string
  webhook: string
  key?: string | null
  state: WebhookDeliveryState
  createdAt: number
  updatedAt?: number
  status?: number | null
  error?: string | null
  body?: string
}) {
  const updatedAt = row.updatedAt ?? row.createdAt
  await client.execute({
    sql: `INSERT INTO vitehub_webhook_deliveries
      (id, webhook, key, event, body, revision, count, state, attempts, last_status, last_error, due_at, created_at, updated_at)
      VALUES (?, ?, ?, 'comments.send', ?, 1, 1, ?, 1, ?, ?, ?, ?, ?)`,
    args: [row.id, row.webhook, row.key ?? null, row.body ?? "{}", row.state, row.status ?? null, row.error ?? null, row.createdAt, row.createdAt, updatedAt],
  })
}

it("distinguishes an existing delivery from an insertion even when the IDs match", async () => {
  const { client, store } = await openStore()
  try {
    const send = { id: "first", webhook: "members", key: "same", event: "test", body: "{}", dueAt: 0, now: 0 }
    const results = await Promise.all([store.recordOnce(send), store.recordOnce(send)])
    expect(results.map(row => row.created)).toEqual(expect.arrayContaining([true, false]))
    expect(results.map(row => row.id)).toEqual([send.id, send.id])
    await expect(store.recordOnce({ ...send, id: "second" })).resolves.toMatchObject({ id: send.id, created: false })
    await expect(store.recordOnce({ ...send, key: "different" })).rejects.toMatchObject({ code: "WEBHOOKS_STORE_FAILED" })
    await expect(store.recordOnce({ ...send, webhook: "other" })).rejects.toMatchObject({ code: "WEBHOOKS_STORE_FAILED" })
    expect(await store.list()).toHaveLength(1)
  }
  finally {
    client.close()
  }
})

describe("recordOnce index and terminal semantics", () => {
  it("uses the partial webhook-key index for both insert and fallback select with keepTerminal false and true", async () => {
    const { client, store } = await openStore()
    try {
      const indexes = await client.execute("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name IN ('vitehub_webhook_deliveries_webhook_key', 'vitehub_webhook_deliveries_live_state') ORDER BY name")
      expect(indexes.rows.map(row => String(row.name))).toEqual([
        "vitehub_webhook_deliveries_live_state",
        "vitehub_webhook_deliveries_webhook_key",
      ])
      expect(String(indexes.rows[0]?.sql)).toContain("WHERE body <> ''")
      expect(String(indexes.rows[1]?.sql)).toContain("WHERE key IS NOT NULL")

      const captured: Array<InStatement | [string, InArgs?]> = []
      for (const keepTerminal of [false, true]) {
        const batch = vi.spyOn(client, "batch")
        await store.recordOnce({
          id: `whd_${String(keepTerminal)}`,
          webhook: "@whe_1",
          key: `key_${String(keepTerminal)}`,
          event: "comments.send",
          body: "{}",
          dueAt: 10,
          now: 10,
          keepTerminal,
        })
        const statements: Array<InStatement | [string, InArgs?]> = batch.mock.calls.flatMap(([list]) => list)
        batch.mockRestore()
        expect(statements).toHaveLength(2)
        captured.push(...statements)
      }

      for (const statement of captured) {
        if (typeof statement === "string" || Array.isArray(statement)) throw new Error("Expected a parameterized statement.")
        const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${statement.sql}`, args: statement.args })
        const details = plan.rows.map(row => String(row.detail))
        expect(details.some(detail => detail.includes("USING INDEX vitehub_webhook_deliveries_webhook_key (webhook=? AND key=?)") || detail.includes("USING COVERING INDEX vitehub_webhook_deliveries_webhook_key (webhook=? AND key=?)"))).toBe(true)
        expect(details.some(detail => detail.includes("TEMP B-TREE"))).toBe(false)
      }
    }
    finally {
      client.close()
    }
  })

  it("allows retries after terminal deliveries unless keepTerminal is true, and returns the newest matching delivery", async () => {
    const { client, store } = await openStore()
    try {
      await insertDelivery(client, { id: "whd_dead_1", webhook: "@whe_1", key: "k1", state: "dead", createdAt: 100 })
      await insertDelivery(client, { id: "whd_dead_2", webhook: "@whe_1", key: "k1", state: "cancelled", createdAt: 200 })

      await expect(store.recordOnce({
        id: "whd_keep",
        webhook: "@whe_1",
        key: "k1",
        event: "comments.send",
        body: "{}",
        dueAt: 300,
        now: 300,
        keepTerminal: true,
      })).resolves.toEqual({ id: "whd_dead_2", revision: 1, state: "cancelled", created: false })

      await expect(store.recordOnce({
        id: "whd_retry",
        webhook: "@whe_1",
        key: "k1",
        event: "comments.send",
        body: "{}",
        dueAt: 300,
        now: 300,
        keepTerminal: false,
      })).resolves.toEqual({ id: "whd_retry", revision: 1, state: "pending", created: true })
    }
    finally {
      client.close()
    }
  })
})

describe("memberResults", () => {
  it("handles empty input, duplicates, missing webhooks, created_at ties, and trailing dead streaks", async () => {
    const { client, store } = await openStore()
    try {
      expect(await store.memberResults([])).toEqual(new Map())

      await insertDelivery(client, { id: "a_1", webhook: "@streak", state: "dead", createdAt: 10, status: 500, error: "HTTP 500" })
      await insertDelivery(client, { id: "a_2", webhook: "@streak", state: "sent", createdAt: 20, status: 200 })
      await insertDelivery(client, { id: "a_3", webhook: "@streak", state: "dead", createdAt: 30, status: 502, error: "HTTP 502" })
      await insertDelivery(client, { id: "a_4", webhook: "@streak", state: "dead", createdAt: 40, updatedAt: 41, status: 503, error: "HTTP 503" })
      await insertDelivery(client, { id: "a_5", webhook: "@streak", state: "dead", createdAt: 40, updatedAt: 42, status: 504, error: "HTTP 504" })

      await insertDelivery(client, { id: "b_1", webhook: "@all_dead", state: "dead", createdAt: 0, status: 500, error: "HTTP 500" })
      await insertDelivery(client, { id: "b_2", webhook: "@all_dead", state: "dead", createdAt: 5, status: 502, error: "HTTP 502" })

      await insertDelivery(client, { id: "c_1", webhook: "@recovered", state: "dead", createdAt: 10, status: 500, error: "HTTP 500" })
      await insertDelivery(client, { id: "c_2", webhook: "@recovered", state: "sent", createdAt: 20, updatedAt: 25, status: 202 })

      await insertDelivery(client, { id: "d_1", webhook: "@tie_dead", state: "sent", createdAt: 50, status: 200 })
      await insertDelivery(client, { id: "d_2", webhook: "@tie_dead", state: "dead", createdAt: 50, updatedAt: 55, status: 503, error: "HTTP 503" })

      await insertDelivery(client, { id: "e_1", webhook: "@tie_sent", state: "dead", createdAt: 50, status: 503, error: "HTTP 503" })
      await insertDelivery(client, { id: "e_2", webhook: "@tie_sent", state: "sent", createdAt: 50, updatedAt: 56, status: 200 })

      const results = await store.memberResults([
        "@streak",
        "@streak",
        "@all_dead",
        "@recovered",
        "@tie_dead",
        "@tie_sent",
        "@missing",
      ])

      expect([...results.entries()]).toEqual([
        ["@streak", { state: "dead", status: 504, error: "HTTP 504", at: 42, failures: 3 }],
        ["@all_dead", { state: "dead", status: 502, error: "HTTP 502", at: 5, failures: 2 }],
        ["@recovered", { state: "sent", status: 202, error: null, at: 25, failures: 0 }],
        ["@tie_dead", { state: "dead", status: 503, error: "HTTP 503", at: 55, failures: 0 }],
        ["@tie_sent", { state: "sent", status: 200, error: null, at: 56, failures: 0 }],
      ])
    }
    finally {
      client.close()
    }
  })

  it("uses the webhook index and primary key lookup without scanning the deliveries table", async () => {
    const { client, store } = await openStore()
    try {
      const execute = vi.spyOn(client, "execute")
      await store.memberResults(["@whe_1", "@whe_2"])
      const statements: InStatement[] = execute.mock.calls.map(([statement]) => statement)
      execute.mockRestore()
      expect(statements).toHaveLength(1)
      const [statement] = statements
      if (typeof statement === "string") throw new Error("Expected a parameterized statement.")
      const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${statement.sql}`, args: statement.args })
      const details = plan.rows.map(row => String(row.detail))
      expect(details).toContain("SEARCH d USING INDEX sqlite_autoindex_vitehub_webhook_deliveries_1 (id=?)")
      expect(details).toContain("SEARCH n USING COVERING INDEX vitehub_webhook_deliveries_webhook_created (webhook=?)")
      expect(details.some(detail => detail.includes("SCAN vitehub_webhook_deliveries"))).toBe(false)
    }
    finally {
      client.close()
    }
  })
})

it("seeks to the delivery cursor and keeps older IDs at the same time", async () => {
  const { client, store } = await openStore()
  try {
    for (const id of ["a", "b", "c", "d"]) {
      await insertDelivery(client, { id, webhook: "orders", state: "sent", createdAt: 100 })
    }
    await insertDelivery(client, { id: "z", webhook: "orders", state: "sent", createdAt: 90 })
    await insertDelivery(client, { id: "other", webhook: "alerts", state: "sent", createdAt: 99 })
    await insertDelivery(client, { id: "expired", webhook: "orders", state: "sent", createdAt: 98, body: "" })

    const execute = vi.spyOn(client, "execute")
    const page = await store.list({ webhook: "orders", before: { createdAt: 100, id: "c" } })
    const statements: InStatement[] = execute.mock.calls.map(([statement]) => statement)
    execute.mockRestore()

    expect(page.map(row => row.id)).toEqual(["b", "a", "z"])
    expect(statements).toHaveLength(1)
    const [statement] = statements
    if (typeof statement === "string") throw new Error("Expected a parameterized statement.")
    const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${statement.sql}`, args: statement.args })
    expect(plan.rows.some(row => String(row.detail).includes("(created_at,id)<(?,?)"))).toBe(true)
  }
  finally {
    client.close()
  }
})

describe("state listing and pairing expiry indexes", () => {
  it("uses vitehub_webhook_deliveries_state_created for list({ state }) and excludes expired rows", async () => {
    const { client, store } = await openStore()
    try {
      await insertDelivery(client, { id: "d1", webhook: "orders", state: "sent", createdAt: 100 })
      await insertDelivery(client, { id: "d2", webhook: "orders", state: "dead", createdAt: 200 })
      await insertDelivery(client, { id: "d3", webhook: "orders", state: "dead", createdAt: 300, body: "" })
      await insertDelivery(client, { id: "d4", webhook: "orders", state: "dead", createdAt: 400 })

      const execute = vi.spyOn(client, "execute")
      const listed = await store.list({ state: "dead", limit: 10 })
      const statements: InStatement[] = execute.mock.calls.map(([statement]) => statement)
      execute.mockRestore()

      expect(listed.map(row => row.id)).toEqual(["d4", "d2"])
      expect(statements).toHaveLength(1)
      const [statement] = statements
      if (typeof statement === "string") throw new Error("Expected a parameterized statement.")
      const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${statement.sql}`, args: statement.args })
      const details = plan.rows.map(row => String(row.detail))
      expect(details.some(detail => detail.includes("USING INDEX vitehub_webhook_deliveries_state_created (state=?)"))).toBe(true)
      expect(details.some(detail => detail.includes("SCAN vitehub_webhook_deliveries") || detail.includes("TEMP B-TREE"))).toBe(false)
    }
    finally {
      client.close()
    }
  })

  it("uses vitehub_webhook_pairings_expires and owner index during insertPairing cleanup", async () => {
    const client = createClient({ url: ":memory:" })
    try {
      await client.executeMultiple(`${webhooksTables.join(";\n")};`)
      const endpoints = createDrizzleWebhookEndpointStore(drizzle({ client }))
      const base = { address: null, agent: null, host: null, sealed: "sealed" }
      await endpoints.insertPairing({ ...base, id: "expired", owner: "other", state: "waiting", createdAt: 10, expiresAt: 50 })
      await endpoints.insertPairing({ ...base, id: "used_mine", owner: "ana", state: "used", createdAt: 20, expiresAt: 500 })
      await endpoints.insertPairing({ ...base, id: "active_other", owner: "other", state: "waiting", createdAt: 30, expiresAt: 500 })

      const execute = vi.spyOn(client, "execute")
      await endpoints.insertPairing({ ...base, id: "fresh", owner: "ana", state: "waiting", createdAt: 100, expiresAt: 600 })
      const statements: InStatement[] = execute.mock.calls.map(([statement]) => statement)
      execute.mockRestore()

      const deleteStmt = statements.find(stmt => typeof stmt !== "string" && stmt.sql.toLowerCase().startsWith("delete"))
      if (!deleteStmt || typeof deleteStmt === "string") throw new Error("Expected a parameterized DELETE statement.")
      const plan = await client.execute({ sql: `EXPLAIN QUERY PLAN ${deleteStmt.sql}`, args: deleteStmt.args })
      const details = plan.rows.map(row => String(row.detail))
      expect(details.some(detail => detail.includes("USING INDEX vitehub_webhook_pairings_expires (expires_at<?)"))).toBe(true)
      expect(details.some(detail => detail.includes("USING INDEX vitehub_webhook_pairings_owner (owner=?)"))).toBe(true)
      expect(details.some(detail => detail.includes("SCAN vitehub_webhook_pairings"))).toBe(false)

      const remaining = await client.execute("SELECT id FROM vitehub_webhook_pairings ORDER BY id")
      expect(remaining.rows.map(row => String(row.id))).toEqual(["active_other", "fresh"])
    }
    finally {
      client.close()
    }
  })
})
