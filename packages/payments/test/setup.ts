import { createClient } from "@libsql/client"
import { PGlite } from "@electric-sql/pglite"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"

import { createPaymentsRuntime } from "../src/runtime.ts"
import { definePayments, stripe } from "../src/index.ts"

import type { PaymentsDatabase } from "../src/database.ts"
import type { PaidOrder } from "../src/index.ts"
import type { PaymentsRuntimeOptions } from "../src/runtime.ts"

const columns = (big: string) => [
  "order_id text PRIMARY KEY NOT NULL", "status text NOT NULL", `amount ${big} NOT NULL`, "currency text NOT NULL", "name text NOT NULL",
  "email text", "user_id text", `checkout_attempt ${big} NOT NULL`, "session_id text", "session_url text", `session_expires_at ${big}`,
  "payment_intent text", `paid_amount ${big}`, `refunded_amount ${big} NOT NULL`, "claim_token text", `claimed_until ${big}`,
  `attempts ${big} NOT NULL`, "last_error text", `created_at ${big} NOT NULL`, `updated_at ${big} NOT NULL`, `paid_at ${big}`, `fulfilled_at ${big}`,
].join(", ")

const ddl = (big: string) => [
  `CREATE TABLE vitehub_payments (${columns(big)})`,
  "CREATE UNIQUE INDEX vitehub_payments_session ON vitehub_payments (session_id)",
  "CREATE INDEX vitehub_payments_intent ON vitehub_payments (payment_intent)",
].join(";\n")

let sharedPglite: Promise<PGlite> | undefined

export const dialects = {
  sqlite: async (): Promise<PaymentsDatabase> => {
    const client = createClient({ url: ":memory:" })
    await client.executeMultiple(`${ddl("integer")};`)
    return drizzle({ client })
  },
  postgres: async (): Promise<PaymentsDatabase> => {
    sharedPglite ??= (async () => {
      const client = new PGlite()
      await client.exec(`${ddl("bigint")};`)
      return client
    })()
    const client = await sharedPglite
    await client.exec("DELETE FROM vitehub_payments;")
    return drizzlePostgres({ client })
  },
}

export const webhookSecret = "whsec_test_secret"

export async function signedRequest(event: { type: string, object: Record<string, unknown> }, secret = webhookSecret, url = "https://shop.test/_vitehub/payments/webhook"): Promise<Request> {
  const body = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, object: "event", type: event.type, data: { object: event.object } })
  const t = Math.floor(Date.now() / 1000)
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)))
  const hex = [...signature].map(byte => byte.toString(16).padStart(2, "0")).join("")
  return new Request(url, { method: "POST", headers: { "stripe-signature": `t=${t},v1=${hex}`, "content-type": "application/json" }, body })
}

export function completed(session: string, fields: Record<string, unknown> = {}) {
  return { type: "checkout.session.completed", object: { id: session, object: "checkout.session", payment_status: "paid", amount_total: 1990, currency: "eur", payment_intent: `pi_${session}`, customer_details: { email: "payer@example.com" }, ...fields } }
}

export function makeRuntime(db: PaymentsDatabase, onPaid: (order: PaidOrder) => unknown, options: Partial<PaymentsRuntimeOptions> & { clock?: { now: number } } = {}) {
  const clock = options.clock ?? { now: 1_800_000_000_000 }
  const runtime = createPaymentsRuntime({ definition: definePayments({ provider: stripe(), onPaid }), useDatabase: () => ({ db }), local: true, now: () => clock.now, ...options })
  return { runtime, clock }
}

export const order = (id = "order-1") => ({ order: id, amount: 1990, currency: "EUR", name: "Printed book", email: "buyer@example.com", successUrl: "https://shop.test/done?s={CHECKOUT_SESSION_ID}", cancelUrl: "https://shop.test/cart" })
