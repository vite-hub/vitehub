import { execFile } from "node:child_process"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { createClient } from "@libsql/client"
import { PGlite } from "@electric-sql/pglite"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres"
import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import { Miniflare } from "miniflare"
import { afterAll, vi } from "vitest"

import { paymentsPostgresSchema } from "../src/database.ts"
import { createPaymentsRuntime } from "../src/runtime.ts"
import { definePayments, stripe } from "../src/index.ts"

import type { PaymentsDatabase } from "../src/database.ts"
import type { DefinePaymentsOptions, PaymentProvider, PaymentSessionState } from "../src/index.ts"
import type { PaymentsRuntimeOptions } from "../src/runtime.ts"

async function generateSqliteMigration(): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "vitehub-payments-"))
  try {
    const config = join(dir, "drizzle.config.mjs")
    await writeFile(config, `export default ${JSON.stringify({ dialect: "sqlite", schema: join(import.meta.dirname, "../src/database.ts"), out: join(dir, "out") })}`)
    await promisify(execFile)(process.execPath, [join(import.meta.dirname, "../node_modules/drizzle-kit/bin.js"), "generate", "--config", config], { cwd: join(import.meta.dirname, "..") })
    const [folder] = await readdir(join(dir, "out"))
    const migration = await readFile(join(dir, "out", folder!, "migration.sql"), "utf8")
    return migration.split("--> statement-breakpoint").map(statement => statement.trim()).filter(Boolean)
  }
  finally {
    await rm(dir, { force: true, recursive: true })
  }
}

async function generatePostgresMigration(): Promise<string[]> {
  return await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson(paymentsPostgresSchema))
}

let sqliteMigration: Promise<string[]> | undefined
let postgresMigration: Promise<string[]> | undefined
let sharedPglite: Promise<PGlite> | undefined
let sharedWorker: Miniflare | undefined

afterAll(async () => {
  await sharedWorker?.dispose()
  await (await sharedPglite)?.close()
})

export const dialects = {
  sqlite: async (migrate = true): Promise<PaymentsDatabase> => {
    const client = createClient({ url: ":memory:" })
    if (migrate) for (const statement of await (sqliteMigration ??= generateSqliteMigration())) await client.execute(statement)
    return drizzle({ client })
  },
  d1: async (migrate = true): Promise<PaymentsDatabase> => {
    sharedWorker ??= new Miniflare({ compatibilityDate: "2026-07-14", d1Databases: ["DB"], modules: true, script: "export default { fetch() { return new Response('payments d1 test') } }" })
    const database = await sharedWorker.getD1Database("DB")
    const statements = ["DROP TABLE IF EXISTS vitehub_payments", "DROP TABLE IF EXISTS vitehub_payment_sessions", ...migrate ? await (sqliteMigration ??= generateSqliteMigration()) : []]
    await database.batch(statements.map(statement => database.prepare(statement)))
    return drizzleD1(database)
  },
  postgres: async (migrate = true): Promise<PaymentsDatabase> => {
    const client = await (sharedPglite ??= PGlite.create())
    await client.exec("DROP TABLE IF EXISTS vitehub_payments; DROP TABLE IF EXISTS vitehub_payment_sessions")
    if (migrate) for (const statement of await (postgresMigration ??= generatePostgresMigration())) await client.exec(statement)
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

export function stripeServer(options: { rejectEmail?: string } = {}) {
  const keys = new Map<string, { body: string, id: string }>()
  const sessionBodies = new Map<string, URLSearchParams>()
  const states = new Map<string, PaymentSessionState>()
  const posts: string[] = []
  const gets: string[] = []
  let dropNextResponse = false
  let failGets = false
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname
    if (init?.method !== "POST") {
      const id = path.split("/").at(-1)!
      gets.push(id)
      if (failGets) return Response.json({ error: { message: "Stripe is down" } }, { status: 500 })
      const state = states.get(id)
      if (typeof state === "object") {
        return Response.json({
          id, status: "complete", payment_status: "paid", amount_total: state.amount, currency: state.currency,
          payment_intent: { id: state.paymentIntent, latest_charge: { amount_refunded: state.refundedAmount ?? 0, refunded: state.fullyRefunded ?? false } },
        })
      }
      return Response.json({ id, status: state ?? "open", payment_status: "unpaid" })
    }
    const key = new Headers(init.headers).get("idempotency-key") ?? ""
    const body = String(init.body)
    posts.push(key)
    const known = keys.get(key)
    if (known && known.body !== body) return Response.json({ error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters they were first used with." } }, { status: 400 })
    const id = known?.id ?? `cs_test_${keys.size + 1}`
    keys.set(key, { body, id })
    if (options.rejectEmail && new URLSearchParams(body).get("customer_email") === options.rejectEmail) return Response.json({ error: { message: "Invalid email address" } }, { status: 400 })
    sessionBodies.set(id, new URLSearchParams(body))
    if (dropNextResponse) {
      dropNextResponse = false
      throw new TypeError("fetch failed")
    }
    return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}`, expires_at: 1_800_086_400 })
  })
  return {
    fetcher,
    posts,
    gets,
    states,
    sessionBodies,
    dropNextResponse: () => { dropNextResponse = true },
    failGets: (value: boolean) => { failGets = value },
  }
}

export function makeRuntime(db: PaymentsDatabase, onPaid: DefinePaymentsOptions["onPaid"], { provider = stripe(), clock = { now: 1_800_000_000_000 }, ...options }: Partial<PaymentsRuntimeOptions> & { clock?: { now: number }, provider?: PaymentProvider } = {}) {
  const runtime = createPaymentsRuntime({ definition: definePayments({ provider, onPaid }), useDatabase: () => ({ db }), local: true, now: () => clock.now, ...options })
  return { runtime, clock }
}

export const order = (id = "order-1") => ({ order: id, amount: 1990, currency: "EUR", name: "Printed book", email: "buyer@example.com", successUrl: "https://shop.test/done?s={CHECKOUT_SESSION_ID}", cancelUrl: "https://shop.test/cart" })
